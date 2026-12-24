import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {allocatedBounds, bouncerKeyboardDevice, disableFeatures, featureReady, mode, motionPreferenceSettled, paintFrame, paintsActor, poll,
    probeDesktop, probeScale, shellErrorsSince, shellLogOffset, shot, spawnTaskbarWindow, wait} from '../common.js';
import {tapKey} from '../interactionPerf.js';

function searchLabels(actor) {
    return actor instanceof St.Label ? [actor] : actor.get_children().flatMap(searchLabels);
}

async function withSearch(ext, check, name, run) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error(`${name} requires isolated settings`);
    const offset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const drawer = await featureReady(ext, 'app-drawer');
    const saved = [];
    const save = (owner, ...keys) => {
        for (const key of keys)
            saved.push([owner, key, owner.get_user_value(key)]);
    };
    save(settings, 'drawer-calculator', 'drawer-search-personal', 'drawer-dictionary',
        'drawer-wikipedia-asked', 'drawer-wikipedia',
        'drawer-web-suggestions', 'drawer-web-suggestions-asked');
    save(iface, 'color-scheme');
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const textScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
    const until = async (label, predicate) => check(`${name}: ${label}`, await poll(predicate, 6000, 20));
    const rows = key => {
        const section = drawer._resultSections.get(key);
        return section ? drawer._resultChildren(section.group) : [];
    };
    const search = async query => {
        if (!drawer.isOpen)
            drawer.open(null, Main.layoutManager.primaryIndex);
        drawer._entry.grab_key_focus();
        await until('entry focused', () => drawer.isOpen && !drawer.isAnimating &&
            drawer._entry.clutter_text.has_key_focus() && !!Main.inputMethod.currentFocus);
        drawer._entry.set_text(query);
        await until(`results for ${query}`, () => drawer._results.mapped && drawer._renderedQuery === query &&
            !drawer.isAnimating && !drawer._searchTimeoutId && !drawer._resultsRenderId);
        await paintFrame();
    };
    const shots = async (subject, target, verify) => {
        if (mode !== 'shots')
            return;
        const {isLightShell, wantsLightClass} = await import(`file://${ext.path}/lib/shellStyle.js`);
        for (const [scheme, light] of [['prefer-light', true], ['prefer-dark', false]]) {
            iface.set_string('color-scheme', scheme);
            await until(`${scheme} ready`, () => isLightShell() === light &&
                drawer._panel.has_style_class_name('andromeda-drawer-light') === wantsLightClass());
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
            await paintFrame();
            await until('result allocated', () => target()?.has_allocation());
            drawer._scrollToButton(target());
            await paintFrame();
            await verify?.();
            await shot(`drawer-${subject}-${light ? 'light' : 'dark'}-s${scale}-text${textScale}`, drawer._panel);
        }
    };
    let restoreScale;
    try {
        await probeDesktop(ext, check, name);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, scale === 2 ? 2 : null);
        check(`${name}: display and text scales`,
            Math.abs(global.display.get_monitor_scale(Main.layoutManager.primaryIndex) - scale) < 0.01 &&
            Math.abs(iface.get_double('text-scaling-factor') - textScale) < 0.01);
        settings.set_boolean('drawer-calculator', true);
        settings.set_boolean('drawer-search-personal', true);
        settings.set_boolean('drawer-dictionary', false);
        settings.set_boolean('drawer-wikipedia', false);
        settings.set_boolean('drawer-wikipedia-asked', true);
        settings.set_boolean('drawer-web-suggestions', false);
        settings.set_boolean('drawer-web-suggestions-asked', true);
        // Earlier scope searches share the bus with the FileManager1 fixture.
        const disabled = drawer._searchSettings.get_strv('disabled');
        if (!disabled.includes('org.gnome.Nautilus.desktop')) {
            save(drawer._searchSettings, 'disabled');
            drawer._searchSettings.set_strv('disabled', [...disabled, 'org.gnome.Nautilus.desktop']);
        }
        await run({drawer, settings, iface, save, search, rows, shots, until});
    } finally {
        if (drawer._enabled)
            drawer.close(false);
        for (const [owner, key, value] of saved.reverse()) {
            if (value)
                owner.set_value(key, value);
            else
                owner.reset(key);
        }
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        await restoreScale?.();
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL|Can't update stage views/);
    check(`${name}: no shell errors`, !errors.length, errors);
}

const clipboardText = () => new Promise(resolve =>
    St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, value) => resolve(value)));

async function withClipboard(ext, run) {
    const history = await featureReady(ext, 'clipboard');
    await history._pinsLoaded;
    const {copyPrivateText} = await import(`file://${ext.path}/features/clipboard.js`);
    const previous = await clipboardText();
    const items = history._items.splice(0);
    const newest = history._newestHash;
    try {
        await run(history);
    } finally {
        copyPrivateText(previous ?? '');
        history._items.splice(0, history._items.length, ...items);
        history._newestHash = newest;
        history._refresh();
    }
}

export async function drawerCalculator(ext, check) {
    await withSearch(ext, check, 'drawerCalculator', async ({drawer, settings, search, shots, until}) => {
        const card = () => drawer._resultRows.get('calculator');
        const texts = () => searchLabels(card()).map(label => label.text);
        settings.set_boolean('drawer-dictionary', true);
        await withClipboard(ext, async () => {
            await search('15% of 240');
            check('drawerCalculator: math card leads results', card() && drawer._resultButtons[0] === card() &&
                drawer._resultChildren(drawer._results)[0] === card() && texts().includes('36') &&
                texts().includes('15% of 240 =') && texts().includes('Calculated on this computer'));
            await shots('calculator', card);
            card()._drawerButtons[1].emit('clicked', Clutter.BUTTON_PRIMARY);
            check('drawerCalculator: Copy copies 36', drawer.isOpen && texts().includes('Copied') &&
                await clipboardText() === '36');
            await until('Copy feedback clears', () => texts().includes('Copy'));
            await search('2^10');
            tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            await until('Enter copies the first result', () => texts().includes('Copied'));
            check('drawerCalculator: copied number has no thousands separators',
                texts().includes('1,024') && await clipboardText() === '1024');
            await search('5 ft in cm');
            const chips = () => card()._drawerButtons.slice(2);
            check('drawerCalculator: equivalent lengths', texts().includes('152.4 cm') && texts().includes('5 ft =') &&
                texts().includes('Also: tap one to copy it') && chips().map(chip => chip.label).join('|') === '1.524 m|60 in|1.667 yd');
            const checkChips = () => until('three chips and labels paint inside the card', () => {
                if (!card()?.has_allocation() || chips().length !== 3)
                    return false;
                const bounds = allocatedBounds(card());
                return chips().every(chip => {
                    if (!chip.has_allocation() || !paintsActor(chip.child) || !chip.child.has_allocation())
                        return false;
                    const rect = allocatedBounds(chip);
                    const style = chip.get_theme_node();
                    return rect.width > 0 && rect.height > 0 && rect.x >= bounds.x && rect.right <= bounds.right &&
                        rect.y >= bounds.y && rect.bottom <= bounds.bottom && chip.child.text === chip.label &&
                        chip.child.width > 0 && chip.child.height > 0 && style.get_border_width(St.Side.TOP) > 0 &&
                        style.get_border_color(St.Side.TOP).alpha > 0;
                });
            });
            await checkChips();
            const node = card().get_theme_node();
            const [, height] = card().child.get_preferred_height(node.adjust_for_width(card().width));
            check('drawerCalculator: content fits before the next section',
                card().height >= node.adjust_preferred_height(height, height)[1] - 1 &&
                card().get_next_sibling().allocation.y1 >= card().allocation.y2 &&
                chips().every(chip => chip.allocation.y2 <= chip.get_parent().height + 1));
            await shots('calculator-units', card, checkChips);
            // Leave room for just the first two even on a wide display.
            const [first, second, third] = chips();
            const row = first.get_parent();
            const gap = row.get_theme_node().get_length('spacing');
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const inset = Math.max(0, Math.floor((row.width - first.width - second.width - gap) / scale));
            try {
                row.set_style(`margin-right: ${inset}px;`);
                await until('third chip wraps below the first', () =>
                    third.has_allocation() && third.allocation.y1 >= first.allocation.y2);
                await checkChips();
                card()._drawerButtons[1].grab_key_focus();
                for (const chip of chips()) {
                    tapKey(bouncerKeyboardDevice(), Clutter.KEY_Tab);
                    await until(`Tab focuses ${chip.label}`, () => chip.can_focus && chip.has_key_focus());
                }
            } finally {
                row.set_style(null);
            }
            card()._drawerButtons[3].emit('clicked', Clutter.BUTTON_PRIMARY);
            check('drawerCalculator: chip copies its own value', await clipboardText() === '60 in');
            settings.set_boolean('drawer-calculator', false);
            await until('switch removes the card', () => !card());
            settings.set_boolean('drawer-calculator', true);
            await until('switch restores the card', () => !!card());
            await search('2026');
            check('drawerCalculator: year has no answer card', !card() && !drawer._resultRows.has('dictionary') &&
                !drawer._resultRows.has('translate'));
        });
    });
}

export async function drawerAnswers(ext, check) {
    await withSearch(ext, check, 'drawerAnswers', async ({drawer, settings, iface, save, search, shots, until}) => {
        save(settings, 'drawer-time', 'drawer-weather');
        save(iface, 'clock-format');
        iface.set_string('clock-format', '24h');

        const state = drawer._answers;
        const originalWiki = state._wikipedia;
        const originalOwn = state._ownWeather;
        const originalNamed = state._namedWeather;
        const originalApp = state._weatherApp;
        const originalWeatherCache = state._weatherCache;
        const originalWeb = drawer._webSuggestionsClient;
        const originalLaunch = Gio.AppInfo.launch_default_for_uri;
        const wikiRequests = [], weatherRequests = [], webRequests = [], launches = [];
        let resolveWiki, resolvePhoto;
        let wikiDestroyed = 0;
        const article = {title: 'Ada Lovelace', description: 'English mathematician',
            text: 'Ada Lovelace wrote the first published algorithm for the Analytical Engine.',
            thumbnail: null, url: 'https://en.wikipedia.org/wiki/Ada_Lovelace'};
        const washington = {title: 'George Washington', description: 'First president of the United States',
            text: 'George Washington was the first president of the United States.',
            thumbnail: null, url: 'https://en.wikipedia.org/wiki/George_Washington'};
        const forecastInfo = (value, timestamp, icon) => ({
            is_valid: () => true, is_daytime: () => true, get_value_update: () => [true, timestamp],
            get_value_temp: () => [true, value], get_value_conditions: () => [false, 0, 0], get_icon_name: () => icon,
            get_symbolic_icon_name: () => `${icon}-symbolic`,
        });
        const current = () => {
            const timestamp = GLib.DateTime.new_now_utc().to_unix();
            return {...forecastInfo(48, timestamp, 'weather-few-clouds'),
                get_location: () => null,
                get_conditions: () => 'Partly cloudy', get_sky: () => '',
                get_value_temp_max: () => [true, 48], get_value_temp_min: () => [true, 39],
                get_value_apparent: () => [true, 42], get_attribution: () => '<a href="https://met.no">MET Norway</a>',
                get_forecast_list: () => [1, 2, 3, 4, 5].map(hour =>
                    forecastInfo(48 - hour, timestamp + hour * 3600, 'weather-clear')),
            };
        };
        state._ownWeather = () => null;
        state._weatherApp = () => null;
        state._weatherCache = new Map();
        state._namedWeather = () => ({
            ...current(),
            valid: false,
            is_valid() { return this.valid; },
            connect(_signal, callback) { this.updated = callback; return 1; },
            disconnect() { this.updated = null; },
            update() { weatherRequests.push(this); },
            abort() { this.aborted = true; },
            finish(valid) { this.valid = valid; this.updated?.(); },
        });
        state._wikipedia = {
            search(topic, token) {
                wikiRequests.push({topic, token, started: GLib.get_monotonic_time()});
                if (topic === 'Grace Hopper')
                    return new Promise(resolve => { resolveWiki = resolve; });
                if (topic === 'Mercury' || topic === 'Paris' || topic === 'apple')
                    return Promise.resolve(null);
                if (topic === 'george washington')
                    return Promise.resolve(washington);
                return Promise.resolve(topic === 'GNOME Shell' ? {
                    title: topic, description: 'Desktop shell', text: 'GNOME Shell is part of the GNOME desktop.',
                    thumbnail: 'https://upload.wikimedia.org/example.png', url: 'https://en.wikipedia.org/wiki/GNOME_Shell',
                } : article);
            },
            thumbnail() { return new Promise(resolve => { resolvePhoto = resolve; }); },
            destroy() { wikiDestroyed++; },
        };
        drawer._webSuggestionsClient = {
            async search(query) { webRequests.push(query); return []; },
            destroy() {},
        };
        const card = key => drawer._resultRows.get(key);
        const texts = key => card(key) ? searchLabels(card(key)).map(label => label.text) : [];
        const answerKeys = ['translate', 'calculator', 'time', 'weather', 'dictionary', 'wikipedia', 'wikipedia-prompt'];
        const oneCard = key => check(`drawerAnswers: only ${key} is shown`,
            answerKeys.filter(candidate => card(candidate)).join() === key);
        const click = (key, index) => card(key)._drawerButtons[index].emit('clicked', Clutter.BUTTON_PRIMARY);
        let restoreDrawer;
        try {
            settings.set_boolean('drawer-time', true);
            settings.set_boolean('drawer-weather', true);
            settings.set_boolean('drawer-dictionary', true);
            settings.set_boolean('drawer-web-suggestions', true);
            await withClipboard(ext, async () => {
                await search('time in Tokyo');
                oneCard('time');
                check('drawerAnswers: time stays local and leads Enter', !webRequests.length &&
                    drawer._firstSearchResult() === card('time') &&
                    texts('time').some(text => text.startsWith('Tokyo, Japan ·')));
                const heading = card('time').child.first_child;
                check('drawerAnswers: the card fills its width and hides the command row',
                    heading.width > card('time').width * 0.9 && !card('command'),
                    {heading: heading.width, card: card('time').width});
                await shots('time', () => card('time'));
                card('time')._drawerButtons[1].grab_key_focus();
                tapKey(bouncerKeyboardDevice(), Clutter.KEY_space);
                await until('Space copies the time', () => texts('time').includes('Copied'));
                check('drawerAnswers: copied clock only', drawer.isOpen && await clipboardText() === texts('time')[0]);
                await search('15:00 UTC in JST');
                oneCard('time');
                check('drawerAnswers: conversion shows source and next day',
                    texts('time').includes('00:00 in JST') && texts('time').includes('15:00 in UTC =') &&
                    texts('time').some(text => text.startsWith('Next day,')));
                settings.set_boolean('drawer-time', false);
                await until('time switch hides its card', () => !card('time'));
            });

            await search('weather in Paris');
            oneCard('weather');
            check('drawerAnswers: named weather loading', texts('weather').includes('Getting the weather…'));
            await until('named weather starts', () => weatherRequests.length === 1);
            weatherRequests[0].finish(true);
            await until('forecast is visible', () => texts('weather').includes('High 48° · Low 39°'));
            check('drawerAnswers: named weather facts and all six columns',
                ['Paris, France · Partly cloudy', 'Feels like 42°', 'Now', '43°', 'MET Norway']
                    .every(text => texts('weather').includes(text)) && drawer._firstSearchResult() === card('web-query'));
            await shots('weather', () => card('weather'));
            await search('weather in London');
            await until('second place requested', () => weatherRequests.length === 2);
            weatherRequests[1].finish(false);
            await until('named weather reports failure', () => texts('weather').includes("Couldn't get the weather"));
            await search('weather London');
            await until('typing again retries failed weather', () => weatherRequests.length === 3);
            settings.set_boolean('drawer-weather', false);
            await until('weather switch hides its card', () => !card('weather'));
            weatherRequests[2].finish(true);
            check('drawerAnswers: turning off weather aborts a pending update',
                weatherRequests[2].aborted && !card('weather'));

            settings.set_boolean('drawer-web-suggestions', false);
            settings.set_boolean('drawer-web-suggestions-asked', false);
            settings.set_boolean('drawer-wikipedia-asked', false);
            await search('what is an apple');
            await until('dictionary answers before Wikipedia consent', () => !!card('dictionary'));
            oneCard('dictionary');
            check('drawerAnswers: dictionary hit asks nothing', !card('wikipedia-prompt') && !wikiRequests.length);

            await search('who is Ada Lovelace');
            oneCard('wikipedia-prompt');
            check('drawerAnswers: one consent prompt and no request', !card('web-prompt') && !wikiRequests.length &&
                texts('wikipedia-prompt').includes('What you search for is sent to Wikipedia'));
            const accepted = GLib.get_monotonic_time();
            click('wikipedia-prompt', 0);
            await until('Turn on loads the Wikipedia card', () => !!card('wikipedia'));
            oneCard('wikipedia');
            check('drawerAnswers: consent saved and question debounced',
                settings.get_boolean('drawer-wikipedia-asked') && settings.get_boolean('drawer-wikipedia') &&
                wikiRequests[0]?.topic === 'Ada Lovelace' && wikiRequests[0].started - accepted >= 500000);
            check('drawerAnswers: article and attribution are visible',
                texts('wikipedia').includes(article.text) && texts('wikipedia').includes('Wikipedia · CC BY-SA 4.0') &&
                drawer._firstSearchResult() === card('wikipedia') && !card('command'));
            await shots('wikipedia', () => card('wikipedia'));

            await search('what is an apple');
            await until('dictionary answers with Wikipedia on', () => !!card('dictionary'));
            await until('Wikipedia looks up the dictionary headword', () => wikiRequests.length > 1);
            oneCard('dictionary');
            check('drawerAnswers: dictionary hit sends the headword once',
                wikiRequests.length === 2 && wikiRequests[1].topic === 'apple');
            await search('wiki Mercury');
            await until('disambiguation request finishes', () => wikiRequests.some(request => request.topic === 'Mercury'));
            await paintFrame();
            check('drawerAnswers: disambiguation has no card', answerKeys.every(key => !card(key)));

            await search('wiki GNOME Shell');
            await until('article appears while its photo is pending', () => !!(card('wikipedia') && resolvePhoto));
            const picturedCard = card('wikipedia');
            const photo = picturedCard.child.first_child.last_child;
            check('drawerAnswers: pending photo reserves no space', !photo.visible);
            const png = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAKAAAABkAQMAAAA7eKnMAAAABlBMVEUwK1F3cazcRxERAAAAKklEQVR42mNgAALG/3DQwAADo4KjgiQKglijgqOCo4KDT3C0sBoVpJIgAN56xgklDjAQAAAAAElFTkSuQmCC');
            resolvePhoto(new GLib.Bytes(png));
            await until('photo paints in the existing card', () =>
                card('wikipedia') === picturedCard && paintsActor(photo) && photo.has_allocation() &&
                photo.get_first_child().content);

            await search('who is Grace Hopper');
            await until('request pending before close', () => !!resolveWiki);
            drawer.close(false);
            check('drawerAnswers: close cancels the request and clears answers',
                wikiRequests.at(-1).token.is_cancelled() && !state._query && answerKeys.every(key => !card(key)));
            resolveWiki(article);
            resolveWiki = null;
            await search('Paris');
            check('drawerAnswers: reopening drops the late article and a bare place has no time or weather card',
                !card('time') && !card('weather') && !card('wikipedia'));
            await search('who is Ada Lovelace');
            await until('Wikipedia card returns', () => !!card('wikipedia'));
            settings.set_boolean('drawer-wikipedia', false);
            await until('Wikipedia switch clears the card without asking again',
                () => !card('wikipedia') && !card('wikipedia-prompt'));

            save(drawer._searchSettings, 'disable-external');
            drawer._searchSettings.set_boolean('disable-external', true);
            const query = 'george washington';
            const requestsBeforeNames = wikiRequests.length;
            settings.set_boolean('drawer-wikipedia-asked', false);
            await search(query);
            await wait(550);
            check('drawerAnswers: plain name with Wikipedia off sends nothing and shows no prompt',
                wikiRequests.length === requestsBeforeNames && !card('wikipedia-prompt') && !card('wikipedia'));

            Gio.AppInfo.launch_default_for_uri = url => {
                launches.push(url);
                return true;
            };
            const nameStarted = GLib.get_monotonic_time();
            settings.set_boolean('drawer-wikipedia', true);
            await until('plain name shows its article', () => texts('wikipedia').includes(washington.text));
            const request = wikiRequests[requestsBeforeNames];
            check('drawerAnswers: plain name is sent once after the pause', wikiRequests.length === requestsBeforeNames + 1 &&
                request?.topic === query && request.started - nameStarted >= 500000);
            const web = `${drawer._searchEngine().searchUrl}${encodeURIComponent(query)}`;
            tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            await until('Enter from the entry still searches the web with the article showing', () =>
                !drawer.isOpen && launches.length === 1 && launches[0] === web);

            settings.set_boolean('drawer-dictionary', false);
            await search(query);
            await until('plain name also works with the dictionary off', () => texts('wikipedia').includes(washington.text));
            card('wikipedia').grab_key_focus();
            tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            await until('Enter on a focused plain-name card opens the exact article', () =>
                !drawer.isOpen && launches.length === 2 && launches[1] === washington.url);

            settings.set_boolean('drawer-dictionary', true);
            const terminal = new Gio.Settings({schema_id: 'org.gnome.desktop.default-applications.terminal'});
            const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
            save(settings, 'drawer-commands');
            save(terminal, 'exec');
            save(lockdown, 'disable-command-line');
            settings.set_boolean('drawer-commands', true);
            terminal.set_string('exec', 'true');
            lockdown.set_boolean('disable-command-line', false);
            for (const [text, match] of [['define chickens', () => !!card('dictionary')],
                ['Files', () => drawer._appResults.length > 0], ['ls something', () => !!card('command')]]) {
                const count = wikiRequests.length;
                await search(text);
                await until(`local result for ${text}`, match);
                await wait(550);
                check(`drawerAnswers: ${text} sends no Wikipedia request`, wikiRequests.length === count && !card('wikipedia'));
            }

            await search('who is Grace Hopper');
            await until('request pending before disable', () => !!resolveWiki);
            const destroysBefore = wikiDestroyed;
            restoreDrawer = disableFeatures(ext, ['app-drawer']);
            resolveWiki(article);
            await paintFrame();
            check('drawerAnswers: disable cancels and destroys answer state', !drawer._answers && !state._query &&
                wikiDestroyed > destroysBefore && !state._weatherCache.size && wikiRequests.at(-1).token.is_cancelled());
        } finally {
            Gio.AppInfo.launch_default_for_uri = originalLaunch;
            if (restoreDrawer) {
                originalWiki.destroy();
                originalWeb.destroy();
                await restoreDrawer();
            } else {
                drawer.close(false);
                state._wikipedia = originalWiki;
                state._ownWeather = originalOwn;
                state._namedWeather = originalNamed;
                state._weatherApp = originalApp;
                state._weatherCache = originalWeatherCache;
                drawer._webSuggestionsClient = originalWeb;
            }
        }
    });
}

export async function drawerAnswerCarousel(ext, check) {
    await withSearch(ext, check, 'drawerAnswerCarousel', async ({drawer, settings, iface, save, search, shots, until}) => {
        const {DrawerAnswerCarousel} = await import(`file://${ext.path}/features/drawerAnswerCarousel.js`);
        const state = drawer._answers;
        const originalWiki = state._wikipedia;
        const originalWeb = drawer._webSuggestionsClient;
        const originalLaunch = Gio.AppInfo.launch_default_for_uri;
        const requests = [], photos = [], webRequests = [], launches = [];
        const article = {title: 'Chicken', description: 'Domesticated subspecies of red junglefowl',
            text: 'The chicken is the domesticated subspecies of the red junglefowl.',
            thumbnail: 'https://upload.wikimedia.org/example.png', url: 'https://en.wikipedia.org/wiki/Chicken'};
        const png = GLib.base64_decode('iVBORw0KGgoAAAANSUhEUgAAAKAAAABkAQMAAAA7eKnMAAAABlBMVEUwK1F3cazcRxERAAAAKklEQVR42mNgAALG/3DQwAADo4KjgiQKglijgqOCo4KDT3C0sBoVpJIgAN56xgklDjAQAAAAAElFTkSuQmCC');
        const photoBytes = new GLib.Bytes(png);
        const suggestions = Array.from({length: 12}, (_, i) => `Chicken search suggestion ${i + 1}`);
        const seat = global.stage.context.get_backend().get_default_seat();
        const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
        const [pointerX, pointerY] = global.get_pointer();
        const keyboard = bouncerKeyboardDevice();
        const natural = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'})
            .get_boolean('natural-scroll') ? 1 : -1;
        const now = () => GLib.get_monotonic_time();
        const finger = (dx, dy, flags = Clutter.ScrollFinishFlags.NONE) =>
            pointer.notify_scroll_continuous(now(), dx * natural, dy * natural, Clutter.ScrollSource.FINGER, flags);
        const pointAt = async (target, pick = target) => {
            await until('pointer target allocated', () => target.has_allocation());
            drawer._scrollToButton(target);
            await paintFrame();
            const {x, y, width, height} = allocatedBounds(target);
            pointer.notify_absolute_motion(now(), Math.round(x + width / 2), Math.round(y + height / 2));
            await until('pointer on carousel target', () => {
                const [px, py] = global.get_pointer();
                const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
                return actor && pick.contains(actor) && Math.abs(px - x - width / 2) <= 1 &&
                    Math.abs(py - y - height / 2) <= 1;
            });
        };
        const click = async (target, pick) => {
            await pointAt(target, pick);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(35);
            pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        };
        let touchDown = false;
        const touchAt = async target => {
            await pointAt(target);
            const [x, y] = global.get_pointer();
            touch.notify_touch_down(now(), 0, x, y);
            touchDown = true;
            await wait(35);
            return (dx, dy) => touch.notify_touch_motion(now(), 0, x + Math.round(dx), y + Math.round(dy));
        };
        const liftTouch = () => {
            touch.notify_touch_up(now(), 0);
            touchDown = false;
        };
        const row = () => drawer._resultRows.get('dictionary');
        const wiki = () => row()._items[1].card;
        const definition = () => row()._items[0].card;
        const edge = () => row()._drawerButtons.at(-1);
        const texts = actor => searchLabels(actor).map(label => label.text);
        const allButtons = () => drawer._resultButtons.filter(button => row().contains(button));
        const searchDefinition = async (query = 'define chickens') => {
            await search(query);
            await drawer._dictionarySearch;
            await until('definition carousel allocated', () =>
                row() instanceof DrawerAnswerCarousel && row().has_allocation() && !drawer._resultsRenderId);
            check('drawerAnswerCarousel: a new search starts on the definition',
                row().selectedIndex === 0 && row()._position === 0);
        };
        const settle = async (index, label) => {
            await until(label, () => row()?.selectedIndex === index && row()._position === index &&
                !row()._timeline && !row().scrolling && !drawer._resultsRenderId);
            await paintFrame();
        };
        const key = symbol => tapKey(keyboard, symbol);
        const forward = () => row().rtl ? Clutter.KEY_Left : Clutter.KEY_Right;
        const back = () => row().rtl ? Clutter.KEY_Right : Clutter.KEY_Left;
        const resolveArticle = async request => {
            request.resolve(article);
            await until('article and footer visible', () => wiki().mapped &&
                texts(wiki()).includes(article.text) && texts(wiki()).includes('Wikipedia · CC BY-SA 4.0'));
            await until('thumbnail requested', () => photos.length > 0);
            photos.shift().resolve(photoBytes);
            const photo = wiki().child.first_child.last_child;
            await until('photo paints in article', () => photo.has_allocation() && paintsActor(photo) &&
                photo.first_child.content);
        };
        try {
            await motionPreferenceSettled(ext);
            save(iface, 'enable-animations');
            iface.set_boolean('enable-animations', true);
            const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
            save(motion, 'reduced-motion');
            motion.set_string('reduced-motion', 'no-preference');
            state._wikipedia = {
                search(topic, token) {
                    return new Promise(resolve => requests.push({topic, token, resolve, started: now()}));
                },
                thumbnail(url, token) {
                    return new Promise(resolve => photos.push({url, token, resolve}));
                },
                destroy() {},
            };
            drawer._webSuggestionsClient = {
                search: () => new Promise(resolve => webRequests.push(resolve)),
                destroy() {},
            };
            Gio.AppInfo.launch_default_for_uri = url => {
                launches.push(url);
                return true;
            };
            settings.set_boolean('drawer-dictionary', true);
            await search('chickens');
            await until('switch off gives the plain dictionary card', () =>
                row() && !(row() instanceof DrawerAnswerCarousel) && row()._drawerButtons.length === 2);
            check('drawerAnswerCarousel: plain card makes no request', !requests.length);

            settings.set_boolean('drawer-web-suggestions', true);
            settings.set_boolean('drawer-wikipedia', true);
            await searchDefinition();
            let carousel = row();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const definitionHeight = carousel.allocation.get_height();
            const [first, second] = carousel._items;
            check('drawerAnswerCarousel: visible 56 px Wikipedia edge, 8 px gap and no hidden article controls',
                edge().mapped && edge().accessible_name === 'Show Wikipedia article' &&
                Math.abs(second.allocation.get_width() - 56 * scale) <= 1 &&
                Math.abs(first.allocation.get_width() + second.allocation.get_width() + 8 * scale -
                    carousel.allocation.get_width()) <= 1 &&
                !wiki().mapped && !wiki().can_focus && allButtons().length === 3);
            await shots('answer-carousel-definition', definition);
            // The color schemes in the shots reload the search providers, which restarts the search.
            await searchDefinition('define chicken');
            carousel = row();
            await wait(550);
            check('drawerAnswerCarousel: define chicken waits for the edge',
                !requests.length && !state._query.wiki && !drawer._resultRows.has('wikipedia-prompt'));
            await click(edge());
            await settle(1, 'edge click selects Wikipedia');
            check('drawerAnswerCarousel: one request uses the dictionary headword',
                requests.length === 1 && requests[0].topic === 'chicken');
            check('drawerAnswerCarousel: loading holds definition height',
                texts(wiki()).includes('Looking on Wikipedia…') && carousel.allocation.get_height() === definitionHeight);
            requests[0].resolve(null);
            await until('failure in the selected card', () => texts(wiki()).includes("Couldn't get an article from Wikipedia"));

            wiki().grab_key_focus();
            key(back());
            await settle(0, 'Left selects the definition');
            check('drawerAnswerCarousel: Left transfers focus to the definition', definition().has_key_focus());
            definition()._drawerButtons.at(-1).grab_key_focus();
            key(forward());
            await settle(1, 'Right past Copy selects Wikipedia again');
            check('drawerAnswerCarousel: Right transfers focus and retries the failed headword',
                requests.length === 2 && requests[1].topic === 'chicken' && wiki().has_key_focus());
            webRequests.at(-1)(suggestions);
            await until('late web suggestions rendered', () =>
                drawer._resultRows.has(`web-suggestion:${suggestions.at(-1)}`) && !drawer._resultsRenderId);
            check('drawerAnswerCarousel: provider render keeps selection, focus and request',
                row() === carousel && row().selectedIndex === 1 && wiki().has_key_focus() && requests.length === 2);
            await resolveArticle(requests[1]);
            await until('article height settled', () => !carousel._heightTimeline && row().has_allocation());
            check('drawerAnswerCarousel: article and next result follow its height and keep focus',
                carousel.allocation.get_height() === wiki().allocation.get_height() &&
                drawer._resultSections.get('web').header.allocation.y1 >= carousel.allocation.y2 &&
                wiki().has_key_focus() && allButtons().length === 4);
            await shots('answer-carousel-article', wiki);

            key(Clutter.KEY_Down);
            await until('Down leaves the carousel', () => drawer._resultSections.get('web').header.has_key_focus());
            wiki().grab_key_focus();
            key(Clutter.KEY_Up);
            await until('Up returns to search', () => drawer._entry.clutter_text.has_key_focus());
            await searchDefinition();
            await until('web fixture pending', () => !!drawer._webCancellable);
            webRequests.at(-1)(suggestions);
            await until('results can scroll vertically', () =>
                drawer._scroll.vadjustment.upper > drawer._scroll.vadjustment.page_size);
            await pointAt(edge());
            drawer._entry.grab_key_focus();
            const adjustment = drawer._scroll.vadjustment;
            // At the very top this direction can pull the drawer closed, as over any other result.
            adjustment.value = 4;
            await paintFrame();
            const start = adjustment.value;
            finger(0, 35);
            await until('a vertical gesture over the carousel reaches the drawer swipe', () => !!drawer._scrollSequence);
            finger(40, 15);
            finger(0, 0, Clutter.ScrollFinishFlags.VERTICAL);
            await until('vertical scroll moved the results', () => adjustment.value > start);
            check('drawerAnswerCarousel: vertical gesture stays vertical through horizontal wobble',
                row()._position === 0 && requests.length === 2);
            adjustment.value = 0;
            await pointAt(edge());
            const direction = row().rtl ? -1 : 1;
            finger(direction * 100, 0);
            const midSlide = await poll(() => Math.abs(row()._position - 0.5) < 0.01 && row().scrolling, 1000);
            check('drawerAnswerCarousel: horizontal input follows the finger without a request',
                midSlide && row().selectedIndex === 0 && requests.length === 2,
                {position: row()._position, requests: requests.length});
            if (midSlide) {
                const sliding = row(), position = row()._position;
                drawer._flushResults();
                check('drawerAnswerCarousel: render keeps the same card and finger position mid-slide',
                    row() === sliding && row()._position === position && row().scrolling);
                if (mode === 'shots') {
                    // Keep the live gesture in place until the frame is captured.
                    const hold = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 35, () => {
                        finger(0, 0.2);
                        return GLib.SOURCE_CONTINUE;
                    });
                    try {
                        await paintFrame();
                        await shot(`drawer-answer-carousel-mid-slide-s${GLib.getenv('PROBE_SCALE') || 1}-text${GLib.getenv('PROBE_TEXT_SCALE') || 1}`, drawer._panel);
                    } finally {
                        GLib.source_remove(hold);
                    }
                }
            }
            await wait(300);
            check('drawerAnswerCarousel: resting fingers choose nothing before release',
                row().selectedIndex === 0 && row().scrolling && requests.length === 2);
            if (row()._position === 0)
                finger(direction * 100, 0);
            finger(direction * 70, 0);
            finger(0, 0, Clutter.ScrollFinishFlags.HORIZONTAL);
            await settle(1, 'horizontal gesture settles on Wikipedia');
            check('drawerAnswerCarousel: swipe sends one request on release', requests.length === 3 && requests[2].topic === 'chicken');
            await searchDefinition('define chicken');
            check('drawerAnswerCarousel: new search cancels the previous lookup', requests[2].token.is_cancelled());
            requests[2].resolve(article);
            const closing = row();
            edge()._drawerActivate();
            const closingRequest = requests.at(-1);
            drawer.close(false);
            check('drawerAnswerCarousel: close cancels the lookup, scroll and slide',
                closingRequest !== requests[2] && closingRequest.token.is_cancelled() &&
                !closing._timeline && !closing._scrollTimeout && !state._query && !row());
            closingRequest.resolve(article);

            for (const source of ['Open in Wikipedia', 'body', 'footer', 'Enter from search']) {
                await searchDefinition();
                edge()._drawerActivate();
                await settle(1, 'Wikipedia selected for launch');
                const request = requests.at(-1);
                await resolveArticle(request);
                const count = launches.length;
                if (source === 'Enter from search') {
                    drawer._entry.grab_key_focus();
                    key(Clutter.KEY_Return);
                } else if (source === 'Open in Wikipedia') {
                    await click(wiki()._drawerButtons.find(button => button.accessible_name === source));
                } else {
                    const text = source === 'body' ? article.text : 'Wikipedia · CC BY-SA 4.0';
                    await click(searchLabels(wiki()).find(label => label.text === text), wiki());
                }
                await until(`${source} closes the drawer and opens Wikipedia`, () => !drawer.isOpen && launches.length > count);
                check(`drawerAnswerCarousel: ${source} launches the exact article once`,
                    launches.length === count + 1 && launches.at(-1) === article.url);
            }

            await searchDefinition();
            await until('web fixture pending for touch', () => !!drawer._webCancellable);
            webRequests.at(-1)(suggestions);
            await until('touch results can scroll vertically', () => adjustment.upper > adjustment.page_size);
            carousel = row();
            const travel = carousel._items[0].allocation.get_width() - carousel._items[1].allocation.get_width();
            const towardArticle = carousel.rtl ? 1 : -1;
            // TouchSwipe's threshold is in stage pixels and is the only distance the cards don't follow.
            const threshold = 16, recognition = 24 * scale;
            const drag = async (target, progress, jump = false) => {
                const start = carousel.selectedIndex;
                const dx = Math.sign(progress) * towardArticle;
                const move = await touchAt(target);
                if (!jump) {
                    move(dx * recognition, 0);
                    const moved = Math.sign(progress) * (recognition - threshold) / travel;
                    await until('touch recognition starts the slide without a jump', () =>
                        carousel._drag && Math.abs(carousel._position - start - moved) < 0.005);
                }
                move(dx * threshold + progress * towardArticle * travel, 0);
                await until('carousel follows touch by the dragged distance', () =>
                    Math.abs(carousel._position - start - progress) < 0.015);
                await wait(130);
            };
            const count = requests.length;
            await drag(edge(), 0.14);
            liftTouch();
            await settle(0, 'short touchscreen drag returns to definition');
            check('drawerAnswerCarousel: a drag starting on the edge does not click it', requests.length === count);

            let copyClicks = 0;
            const copy = definition()._drawerButtons.at(-1);
            copy.connect('clicked', () => copyClicks++);
            await drag(copy, 0.33);
            finger(direction * 100, 0);
            finger(0, 0, Clutter.ScrollFinishFlags.HORIZONTAL);
            await paintFrame();
            check('drawerAnswerCarousel: the finger owns the slide and sends nothing while held',
                Math.abs(carousel._position - 0.33) < 0.015 && carousel.selectedIndex === 0 && requests.length === count);
            liftTouch();
            await settle(1, 'touch release past a quarter selects Wikipedia');
            check('drawerAnswerCarousel: touch release sends the headword once without clicking Copy',
                requests.length === count + 1 && requests.at(-1).topic === 'chicken' && !copyClicks);

            await drag(wiki(), -0.33, true);
            liftTouch();
            await settle(0, 'touch drag back selects the definition');
            const vertical = await touchAt(edge());
            const verticalStart = adjustment.value;
            vertical(0, -30 * scale);
            await wait(20);
            vertical(0, -70 * scale);
            await wait(130);
            liftTouch();
            check('drawerAnswerCarousel: vertical touch scrolls results without moving the carousel',
                adjustment.value > verticalStart && carousel._position === 0 && requests.length === count + 1);

            await touchAt(edge());
            liftTouch();
            await settle(1, 'touching the edge without dragging still selects Wikipedia');
            check('drawerAnswerCarousel: the edge tap reuses the request', requests.length === count + 1);

            await drag(wiki(), -0.33);
            await searchDefinition('define chicken');
            liftTouch();
            check('drawerAnswerCarousel: a new search cancels a held drag',
                carousel._stopped && !carousel._drag && row().selectedIndex === 0 && requests.length === count + 1);

            save(drawer._searchSettings, 'disable-external');
            drawer._searchSettings.set_boolean('disable-external', true);
            settings.set_boolean('drawer-web-suggestions', false);
            const automaticRequest = async (query, topic = 'chicken') => {
                const count = requests.length;
                const started = now();
                await searchDefinition(query);
                check(`drawerAnswerCarousel: ${query} starts with the definition and no request`,
                    definition().mapped && !wiki().mapped && requests.length === count);
                await until(`automatic lookup for ${query}`, () => requests.length > count);
                const request = requests[count];
                check(`drawerAnswerCarousel: ${query} sends ${topic} once after 500 ms`,
                    requests.length === count + 1 && request.topic === topic && request.started - started >= 500000);
                return request;
            };

            for (const query of ['chickens', 'what is a chicken']) {
                const request = await automaticRequest(query);
                const requestCount = requests.length;
                request.resolve(article);
                await settle(1, `automatic slide for ${query}`);
                check('drawerAnswerCarousel: the article slides in before its photo and keeps entry focus',
                    wiki().mapped && texts(wiki()).includes(article.text) && !wiki().child.first_child.last_child.visible &&
                    drawer._entry.clutter_text.has_key_focus() && allButtons().length === 4 && requests.length === requestCount);
                const launchCount = launches.length;
                key(Clutter.KEY_Return);
                await until(`Enter opens the automatic article for ${query}`, () => !drawer.isOpen);
                check('drawerAnswerCarousel: Enter launches the automatic article once',
                    launches.length === launchCount + 1 && launches.at(-1) === article.url);
            }

            const miss = await automaticRequest('chickens');
            miss.resolve(null);
            await until('automatic miss rendered', () => state._query.carousel.status === 'failure');
            check('drawerAnswerCarousel: automatic miss stays on the definition with no visible message',
                row().selectedIndex === 0 && definition().mapped && !wiki().mapped);
            const beforeRetry = requests.length;
            edge()._drawerActivate();
            await settle(1, 'selecting Wikipedia retries the automatic miss');
            check('drawerAnswerCarousel: retry sends the same headword and shows loading',
                requests.length === beforeRetry + 1 && requests.at(-1).topic === 'chicken' &&
                texts(wiki()).includes('Looking on Wikipedia…'));
            requests.at(-1).resolve(null);

            const pending = await automaticRequest('what is a chicken');
            const beforeVisit = requests.length;
            edge()._drawerActivate();
            await settle(1, 'user selects Wikipedia during automatic lookup');
            check('drawerAnswerCarousel: selecting during the lookup shows loading and reuses the request',
                texts(wiki()).includes('Looking on Wikipedia…') && requests.length === beforeVisit);
            edge()._drawerActivate();
            await settle(0, 'user returns to the definition before the reply');
            pending.resolve(article);
            await until('article rendered behind the edge', () => texts(wiki()).includes(article.text));
            check('drawerAnswerCarousel: reply respects the user selection without another request',
                row().selectedIndex === 0 && !wiki().mapped && requests.length === beforeVisit);

            const focused = await automaticRequest('chickens');
            const copyControl = definition()._drawerButtons.at(-1);
            copyControl.grab_key_focus();
            focused.resolve(article);
            await until('article rendered with focus inside the definition', () => texts(wiki()).includes(article.text));
            check('drawerAnswerCarousel: automatic reply leaves keyboard focus and selection in the definition',
                row().selectedIndex === 0 && copyControl.has_key_focus());

            for (const source of ['Copy', 'Enter']) {
                drawer.close(false);
                const request = await automaticRequest('chickens');
                if (source === 'Copy')
                    await click(definition()._drawerButtons.at(-1));
                else
                    key(Clutter.KEY_Return);
                await until(`${source} copies the definition and keeps entry focus`, () => drawer.isOpen &&
                    drawer._entry.clutter_text.has_key_focus() && texts(definition()).includes('Copied'));
                request.resolve(article);
                await until(`article rendered after ${source}`, () => texts(wiki()).includes(article.text));
                check(`drawerAnswerCarousel: definition stays selected after ${source}`,
                    row().selectedIndex === 0 && definition().mapped && drawer._entry.clutter_text.has_key_focus());
            }

            const terminal = new Gio.Settings({schema_id: 'org.gnome.desktop.default-applications.terminal'});
            const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
            save(settings, 'drawer-commands');
            save(terminal, 'exec');
            save(lockdown, 'disable-command-line');
            settings.set_boolean('drawer-commands', true);
            terminal.set_string('exec', 'true');
            lockdown.set_boolean('disable-command-line', false);
            const echo = await automaticRequest('echo', 'echo');
            echo.resolve({title: 'Echo', description: '', text: 'An echo is a reflection of sound.',
                thumbnail: null, url: 'https://en.wikipedia.org/wiki/Echo'});
            await settle(1, 'automatic article selected with a Commands row');
            const command = drawer._resultRows.get('command');
            check('drawerAnswerCarousel: an automatic article keeps the definition rank for Enter',
                command && drawer._firstSearchResult() === command);
        } finally {
            if (touchDown)
                liftTouch();
            drawer.close(false);
            for (const request of requests)
                request.resolve(null);
            for (const photo of photos)
                photo.resolve(null);
            for (const reply of webRequests)
                reply([]);
            pointer.notify_absolute_motion(now(), pointerX, pointerY);
            Gio.AppInfo.launch_default_for_uri = originalLaunch;
            state._wikipedia = originalWiki;
            drawer._webSuggestionsClient = originalWeb;
        }
    });
}

// Feed the real history reader a KeePassXC selection, then a normal selection.
function seedCopy(history, text, password = false) {
    const clipboard = history._clipboard;
    try {
        history._clipboard = {
            get_mimetypes: () => password ? ['text/plain', 'x-kde-passwordManagerHint'] : ['text/plain'],
            get_text: (_type, callback) => callback(clipboard, text),
        };
        history._readClipboard({});
    } finally {
        history._clipboard = clipboard;
    }
}

export async function drawerClipboardNotes(ext, check) {
    await withSearch(ext, check, 'drawerClipboardNotes', async ({drawer, settings, save, search, rows, shots, until}) => {
        save(settings, 'desktop-widgets-enabled');
        settings.set_boolean('desktop-widgets-enabled', true);
        const desktop = await featureReady(ext, 'desktop');
        await until('desktop ready', () => desktop._ready);
        const {desktopStore} = await import(`file://${ext.path}/lib/desktopStore.js`);
        const store = await desktopStore().load();
        const saved = {items: store.items, quickNote: store.quickNote, quickNoteId: store.quickNoteId};
        const secret = 'inv-password-fixture';
        const ordinary = 'Invoice reference 42';
        const created = [];
        const noteWidget = () => desktop._actors.get(store.noteWidgets(created[0]?.id)[0])?._content;
        try {
            store.items = [];
            desktop._queueRender();
            created.push(store.createNote(false, {title: 'Accounts', text: 'Review the invoice'}));
            created.push(store.createNote(false, {text: 'Shopping list'}));
            const note = () => drawer._resultRows.get(`notes:${created[0].id}`);
            await withClipboard(ext, async history => {
                seedCopy(history, secret, true);
                seedCopy(history, ordinary);
                check('drawerClipboardNotes: KeePassXC marker recognized',
                    history._items.some(item => item.text === secret && item.sensitive));
                await search('in');
                check('drawerClipboardNotes: two characters hide personal results',
                    !rows('clipboard').length && !rows('notes').length);
                await search('inv');
                const [copy] = rows('clipboard');
                check('drawerClipboardNotes: matching copy and note only', rows('clipboard').length === 1 &&
                    copy._drawerTitleLabel.text === ordinary && copy._drawerSubtitleLabel.text.includes('Copied ') &&
                    rows('notes').length === 1 && rows('notes')[0] === note() && note()._drawerTitleLabel.text === 'Accounts' &&
                    note()._drawerSubtitleLabel.text.includes('Edited ') &&
                    !searchLabels(drawer._results).some(label => label.text.includes(secret)));
                const sections = drawer._resultChildren(drawer._results);
                const index = key => sections.indexOf(drawer._resultSections.get(key).header);
                check('drawerClipboardNotes: Web Search, Clipboard, Notes', index('web') < index('clipboard') &&
                    index('clipboard') < index('notes'));
                settings.set_boolean('drawer-search-personal', false);
                await until('personal sections hidden', () => !rows('clipboard').length && !rows('notes').length);
                settings.set_boolean('drawer-search-personal', true);
                await until('live results return from the pool', () => rows('clipboard')[0] === copy && !!note());
                await shots('clipboard-notes', note);
                rows('clipboard')[0].emit('clicked', Clutter.BUTTON_PRIMARY);
                check('drawerClipboardNotes: activating clipboard closes and copies',
                    !drawer.isOpen && await clipboardText() === ordinary);
                await until('drawer closed', () => !drawer.isAnimating);
                await search('inv');
                note().emit('clicked', Clutter.BUTTON_PRIMARY);
                await until('activating the note opens its desktop editor', () => !drawer.isOpen &&
                    noteWidget()?.entry.clutter_text.has_key_focus() && noteWidget().entry.text === created[0].text);
            });
        } finally {
            noteWidget()?.endEditing();
            desktop.select(null);
            for (const note of created)
                store.takeNote(note.id);
            store.items = saved.items;
            store.changed(null, saved);
            desktop._queueRender();
        }
    });
}

export async function drawerShortcuts(ext, check) {
    await withSearch(ext, check, 'drawerShortcuts', async ({drawer, save, search, rows, shots, until}) => {
        const bindings = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
        const key = 'show-screenshot-ui';
        save(bindings, key);
        const current = () => rows('shortcuts').find(row => row._drawerTitleLabel.text === 'Screenshot');
        const caps = () => current()?.child.get_last_child().get_children().map(cap => cap.text).join('|');
        const {acceleratorLabel} = await import(`file://${ext.path}/lib/drawerScopes.js`);
        const first = bindings.get_strv(key).find(value => value && value !== 'disabled');
        if (!first)
            bindings.set_strv(key, ['Print']);
        const initial = acceleratorLabel(first || 'Print').join('|');
        await search('screenshot shortcut');
        check('drawerShortcuts: current Screenshot keys', caps() === initial && !current()._drawerSubtitleLabel);
        current().grab_key_focus();
        const letter = initial === 'Super|Shift|S' ? 'P' : 'S';
        bindings.set_strv(key, [`<Shift><Super>${letter.toLowerCase()}`, 'Print']);
        await until('changed binding updates the focused result', () =>
            caps() === `Super|Shift|${letter}` && global.stage.key_focus === current());
        await paintFrame();
        check('drawerShortcuts: keycaps keep their label widths', current().child.get_last_child().get_children()
            .every(cap => cap.width >= cap.get_preferred_width(-1)[1] - 1));
        await shots('shortcuts', current);
        const open = drawer._openSetting;
        let destination;
        try {
            drawer._openSetting = entry => { destination = {...entry, closed: !drawer.isOpen}; };
            current().emit('clicked', Clutter.BUTTON_PRIMARY);
            check('drawerShortcuts: closes before opening Keyboard shortcuts', destination?.closed &&
                destination.page === 'keyboard' && destination.id === 'keyboard-shortcuts');
        } finally {
            drawer._openSetting = open;
        }
    });
}

export async function drawerCommands(ext, check) {
    await withSearch(ext, check, 'drawerCommands', async ({drawer, settings, save, search, rows, shots, until}) => {
        const terminal = new Gio.Settings({schema_id: 'org.gnome.desktop.default-applications.terminal'});
        const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
        save(settings, 'drawer-commands');
        save(terminal, 'exec', 'exec-arg');
        save(lockdown, 'disable-command-line');
        // Enter waits for every provider before it searches the web, and a cold one can take longer than the poll.
        save(drawer._searchSettings, 'disable-external');
        drawer._searchSettings.set_boolean('disable-external', true);
        const folder = GLib.dir_make_tmp('andromeda-command-XXXXXX');
        const script = `${folder}/fake-terminal`;
        const output = Gio.File.new_for_path(`${folder}/output`);
        const row = () => rows('command')[0];
        try {
            GLib.file_set_contents(script, `#!/bin/sh\nprintf '%s\\n' "$@" > "${folder}/part"\nmv "${folder}/part" "${folder}/output"\n`);
            GLib.chmod(script, 0o755);
            terminal.set_string('exec', script);
            terminal.set_string('exec-arg', '-x');
            await search('mktemp --help');
            check('drawerCommands: one row for a program', rows('command').length === 1 &&
                row()._drawerTitleLabel.text === 'Run mktemp --help');
            check('drawerCommands: Enter picks it when no app matches', !drawer._appResults.length &&
                drawer._firstSearchResult() === row());
            await shots('command', row);
            await search('mktemp president');
            check('drawerCommands: Enter leaves ordinary words alone', !!row() && drawer._firstSearchResult() !== row());
            const searchWeb = drawer._searchWeb;
            let searched = '';
            try {
                drawer._searchWeb = query => { searched = query; };
                tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
                check('drawerCommands: Enter searches the web for ordinary words',
                    await poll(() => searched === 'mktemp president', 6000, 20),
                    {searched, open: drawer.isOpen, providers: drawer._providers.map(({id}) => id)});
                check('drawerCommands: ordinary words launch nothing', !output.query_exists(null));
            } finally {
                drawer._searchWeb = searchWeb;
            }
            await search('nosuchprogramhere');
            check('drawerCommands: no row for an unknown word', !row());
            await search('mktemp');
            settings.set_boolean('drawer-commands', false);
            await until('the setting hides the row', () => !row());
            settings.set_boolean('drawer-commands', true);
            await until('the setting shows the row', () => !!row());
            lockdown.set_boolean('disable-command-line', true);
            await until('lockdown hides the row', () => !row());
            lockdown.set_boolean('disable-command-line', false);
            await until('lockdown off shows the row', () => !!row());
            await search("> echo 'a b' | cat; printf 100%");
            check('drawerCommands: > skips web suggestions', drawer._skipWebSuggestions);
            tapKey(bouncerKeyboardDevice(), Clutter.KEY_Return);
            await until('Enter launches the terminal', () => output.query_exists(null));
            const [, bytes] = output.load_contents(null);
            const args = new TextDecoder().decode(bytes);
            check('drawerCommands: the command arrives intact', !drawer.isOpen && args.startsWith('-x\n') &&
                args.endsWith("\necho 'a b' | cat; printf 100%\n"));
        } finally {
            for (const name of ['fake-terminal', 'part', 'output'])
                GLib.unlink(`${folder}/${name}`);
            GLib.rmdir(folder);
        }
    });
}

export async function drawerSearchSwitches(ext, check) {
    await withSearch(ext, check, 'drawerSearchSwitches', async ({settings, save, search, rows, until}) => {
        save(settings, 'drawer-search-windows', 'drawer-search-desks', 'drawer-search-shortcuts');
        const client = spawnTaskbarWindow(ext, 'org.gnome.AndromedaSwitchProbe', '--title=Zebra crossing');
        try {
            const pid = Number(client.get_identifier());
            await until('window mapped', () => global.display.list_all_windows()
                .some(window => window.get_pid() === pid && window.get_compositor_private()?.mapped));
            for (const [section, query] of [['windows', 'zebra'], ['desks', 'desks'], ['shortcuts', 'screenshot shortcut']]) {
                await search(query);
                await until(`${section} show by default`, () => rows(section).length > 0);
                settings.set_boolean(`drawer-search-${section}`, false);
                await until(`${section} hide in open results`, () => !rows(section).length);
                await search('zz');
                await search(query);
                check(`drawerSearchSwitches: ${section} stay hidden on a new search`, !rows(section).length);
                settings.set_boolean(`drawer-search-${section}`, true);
                await until(`${section} come back in open results`, () => rows(section).length > 0);
            }
        } finally {
            client.force_exit();
        }
    });
}

export async function drawerDownloadsDesks(ext, check) {
    const busName = 'org.freedesktop.FileManager1';
    const shown = [];
    const service = Gio.DBusExportedObject.wrapJSObject(`<node>
        <interface name="${busName}">
            <method name="ShowItems">
                <arg type="as" direction="in"/>
                <arg type="s" direction="in"/>
            </method>
        </interface></node>`, {
        ShowItems(uris) { shown.push(...uris); },
    });
    service.export(Gio.DBus.session, '/org/freedesktop/FileManager1');
    let owner, acquired = false;
    try {
        // Queue behind any Files search still winding down from another step.
        owner = Gio.bus_own_name_on_connection(Gio.DBus.session, busName, Gio.BusNameOwnerFlags.NONE,
            () => { acquired = true; }, () => { acquired = false; });
        if (!await poll(() => acquired, 15000, 20))
            throw new Error('Probe could not own FileManager1');
        await withSearch(ext, check, 'drawerDownloadsDesks', async api => {
            await checkDownloads(api, check, shown);
            await checkDesks(ext, check, api);
        });
    } finally {
        if (owner)
            Gio.bus_unown_name(owner);
        service.unexport();
    }
}

async function checkDownloads({drawer, settings, save, search, rows, shots, until}, check, shown) {
    save(settings, 'tote-recent');
    const [file, stream] = Gio.File.new_tmp('drawer-report-XXXXXX');
    try {
        stream.close(null);
        const now = Math.floor(Date.now() / 1000);
        const uri = file.get_uri();
        settings.set_strv('tote-recent', [`download:${now}:${uri}-missing`, `download:${now - 60}:${uri}`]);
        await search('drawer-report');
        const result = () => rows('downloads')[0];
        await until('only the existing download appears', () => rows('downloads').length === 1 &&
            result()._drawerTitleLabel.text === file.get_basename() &&
            result()._drawerSubtitleLabel.text.includes(`Downloaded 1 min ago · ${GLib.format_size(0)}`));
        settings.set_boolean('drawer-search-personal', false);
        await until('personal switch hides Downloads', () => !result());
        settings.set_boolean('drawer-search-personal', true);
        await until('Downloads restored', () => !!result());
        await shots('downloads', result);
        const button = result()._drawerButtons[1];
        check('drawerDownloadsDesks: Show in folder is keyboard accessible', button.can_focus &&
            button.accessible_name === 'Show in folder' && button.child.icon_name === 'folder-open-symbolic' &&
            drawer._resultButtons.includes(button));
        button.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('Show in folder closes and reveals the right file', () =>
            !drawer.isOpen && !drawer.isAnimating && shown.length === 1 && shown[0] === uri);
    } finally {
        file.delete(null);
    }
}

async function checkDesks(ext, check, {drawer, save, search, rows, shots, until}) {
    const manager = global.workspace_manager;
    const previous = manager.get_active_workspace();
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    save(mutter, 'dynamic-workspaces');
    save(wm, 'num-workspaces', 'workspace-names');
    const appId = 'org.gnome.AndromedaSearchDeskProbe';
    const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
    const file = directory.get_child(`${appId}.desktop`);
    const appName = 'Orbit Planner';
    const tracker = Shell.WindowTracker.get_default();
    let client, pid, installed = false;
    const window = () => global.display.list_all_windows().find(w => w.get_pid() === pid);
    try {
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', Math.max(4, manager.n_workspaces));
        wm.set_strv('workspace-names', ['Home', 'Research', 'Mail', 'Music', ...wm.get_strv('workspace-names').slice(4)]);
        await until('at least four desks', () => manager.n_workspaces >= 4);
        const first = manager.get_workspace_by_index(0);
        const second = manager.get_workspace_by_index(1);
        first.activate(global.get_current_time());
        if (file.query_exists(null))
            throw new Error('Desk fixture already installed');
        GLib.mkdir_with_parents(directory.get_path(), 0o755);
        GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${appName}\nExec=true\nIcon=utilities-terminal\n`);
        installed = true;
        await until('fixture app indexed', () => !!Shell.AppSystem.get_default().lookup_app(file.get_basename()));
        client = spawnTaskbarWindow(ext, appId, '--title=Calendar');
        pid = Number(client.get_identifier());
        await until('fixture window mapped', () => window()?.get_compositor_private()?.mapped &&
            tracker.get_window_app(window())?.get_name() === appName);
        window().change_workspace(second);
        first.activate(global.get_current_time());
        await until('fixture on second desk', () => manager.get_active_workspace() === first && window().get_workspace() === second);
        await search('research');
        const target = () => drawer._resultRows.get('desks:1');
        check('drawerDownloadsDesks: matches by name', target()?._drawerTitleLabel.text === 'Research' &&
            target()._drawerSubtitleLabel.text.includes('Desk 2 · 1 window'));
        await search('orbit');
        check('drawerDownloadsDesks: matches by app', target()?._drawerSubtitleLabel.text.includes(`Desk 2 · ${appName}`));
        await search('desks');
        const desks = rows('desks');
        const checked = desks.filter(row => row.child.get_last_child().icon_name === 'object-select-symbolic');
        check('drawerDownloadsDesks: every desk and a single current check', desks.length === manager.n_workspaces &&
            checked.length === 1 && checked[0] === desks[0] && desks[0].accessible_name === 'Home, current desk');
        await shots('desks', () => rows('desks')[3]);
        target().emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('activating switches desks', () => !drawer.isOpen && !drawer.isAnimating &&
            manager.get_active_workspace() === second);
    } finally {
        drawer.close(false);
        if (client) {
            client.force_exit();
            await poll(() => !window(), 5000);
        }
        previous.activate(global.get_current_time());
        if (installed)
            file.delete(null);
    }
}
