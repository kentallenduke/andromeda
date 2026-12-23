import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {stableTree} from '../lib/a11y.js';
import {findPlace} from '../lib/drawerPlaces.js';
import {bareTopic, weatherQuestion, wikipediaQuestion, titleVariants} from '../lib/drawerQuestions.js';
import {timeAnswer, timeQuestion} from '../lib/drawerTime.js';
import {parseDictionaryQuery} from '../lib/dictionary.js';
import {RevealBounds, RoundedBoxClip} from '../lib/roundedClip.js';
import {weatherGicon} from '../lib/weather.js';
import {Wikipedia} from '../lib/wikipedia.js';
import {decodeImage} from '../lib/widgets/imageData.js';
import {weatherClient, weatherCondition} from '../lib/widgets/weather.js';
import {DrawerAnswerCarousel} from './drawerAnswerCarousel.js';
import {DrawerDictionaryCard} from './drawerDictionary.js';

const NET_DELAY = 500;
const WEATHER_TTL = 10 * GLib.TIME_SPAN_MINUTE;
const PHOTO_WIDTH = 112;
const PHOTO_MAX_HEIGHT = 145;
const clockIcon = new Gio.FileIcon({file: Gio.File.new_for_uri(import.meta.url)
    .get_parent().get_parent().resolve_relative_path('icons/andromeda-clock-symbolic.svg')});

function namedWeather(location) {
    return new GWeather.Info({
        location,
        application_id: 'org.gnome.Shell',
        contact_info: 'https://gitlab.gnome.org/GNOME/gnome-shell/-/raw/HEAD/gnome-shell.doap',
        enabled_providers: GWeather.Provider.METAR | GWeather.Provider.MET_NO | GWeather.Provider.OWM,
    });
}

function placeName({name, region}) {
    return region ? `${name}, ${region}` : name;
}

function locationName(location) {
    if (!location)
        return '';
    let country = '', state = '';
    for (let parent = location; parent; parent = parent.get_parent()) {
        if (parent.get_level() === GWeather.LocationLevel.ADM1)
            state = parent.get_name();
        if (parent.get_level() === GWeather.LocationLevel.COUNTRY) {
            country = parent.get_name();
            break;
        }
    }
    const name = location.get_city_name() || location.get_name();
    const withState = ['US', 'CA', 'AU'].includes(location.get_country()) && state && country;
    return placeName({name, region: withState ? `${state}, ${country}` : country});
}

function temperature(info, method = 'get_value_temp') {
    const [ok, value] = info[method](GWeather.TemperatureUnit.DEFAULT);
    return ok && Number.isFinite(value) ? value : null;
}

function degrees(value) {
    return value === null ? '' : `${Math.round(value)}°`;
}

function attribution(info) {
    const plain = info.get_attribution()?.replace(/<[^>]*>/g, '').trim();
    if (!plain)
        return 'MET Norway';
    try {
        return Pango.parse_markup(plain, -1, '\0')[2].replace(/\s+/g, ' ').trim() || 'MET Norway';
    } catch {
        return plain;
    }
}

function weatherAnswer(info, place, hour12, now) {
    const location = info.get_location();
    const zone = place?.zone || location?.get_timezone_str();
    const timezone = (zone && GLib.TimeZone.new_identifier(zone)) || GLib.TimeZone.new_local();
    now = now.to_timezone(timezone);
    const today = now.format('%F');
    const forecasts = [];
    for (const entry of info.get_forecast_list() ?? []) {
        const [ok, timestamp] = entry.get_value_update();
        if (!entry.is_valid() || !ok || !Number.isFinite(timestamp) || timestamp <= 0)
            continue;
        forecasts.push({info: entry, timestamp, date: GLib.DateTime.new_from_unix_utc(timestamp).to_timezone(timezone)});
    }
    forecasts.sort((a, b) => a.timestamp - b.timestamp);
    const current = temperature(info);
    const todayValues = forecasts.filter(entry => entry.date.format('%F') === today)
        .map(entry => temperature(entry.info)).filter(value => value !== null);
    if (todayValues.length && current !== null)
        todayValues.push(current);
    const high = degrees(temperature(info, 'get_value_temp_max') ??
        (todayValues.length ? Math.max(...todayValues) : null));
    const low = degrees(temperature(info, 'get_value_temp_min') ??
        (todayValues.length ? Math.min(...todayValues) : null));
    const feels = degrees(temperature(info, 'get_value_apparent'));

    const hours = [];
    let last = 0;
    for (const entry of forecasts) {
        if (entry.timestamp < now.to_unix() || entry.timestamp - last < 3600)
            continue;
        const format = hour12 ? (entry.date.get_minute() ? '%-I:%M %p' : '%-I %p') : '%H:%M';
        hours.push({info: entry.info, time: entry.date.format(format), temp: degrees(temperature(entry.info))});
        last = entry.timestamp;
        if (hours.length === 5)
            break;
    }
    hours.unshift({info, time: 'Now', temp: degrees(current)});
    const name = place ? placeName(place) : locationName(location);
    const condition = weatherCondition(info);
    return {name, subtitle: name && condition ? `${name} · ${condition}` : name || condition,
        high, low, feels, hours, attribution: attribution(info)};
}

function box(styleClass, properties = {}) {
    return new St.BoxLayout({style_class: styleClass, ...properties});
}

function column(styleClass = '', properties = {}) {
    return box(styleClass, {orientation: Clutter.Orientation.VERTICAL, ...properties});
}

function label(text, role, properties = {}) {
    const actor = new St.Label({text, style_class: `andromeda-drawer-${role}`, ...properties});
    actor.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        ellipsize: Pango.EllipsizeMode.NONE});
    return actor;
}

function cardLabel(text, role, properties) {
    return label(text, `dictionary-${role}`, properties);
}

function iconCircle(child) {
    return new St.Bin({style_class: 'andromeda-drawer-result-icon andromeda-drawer-symbolic-icon',
        y_align: Clutter.ActorAlign.CENTER, clip_to_allocation: true, child});
}

function button(styleClass, child, accessibleName) {
    return new St.Button({style_class: styleClass, child, accessible_name: accessibleName,
        reactive: true, can_focus: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER});
}

function copyButton(card, name, text, wire, current) {
    const content = box('andromeda-drawer-dictionary-copy-content');
    content.add_child(new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 18,
        y_align: Clutter.ActorAlign.CENTER}));
    const caption = cardLabel('Copy', 'copy-label', {y_align: Clutter.ActorAlign.CENTER});
    content.add_child(caption);
    const control = button('andromeda-drawer-dictionary-copy', content, name);
    let feedback = 0;
    const clearFeedback = () => {
        if (feedback)
            GLib.source_remove(feedback);
        feedback = 0;
    };
    card._cancelCopyTimeout = clearFeedback;
    card.connect('destroy', clearFeedback);
    const copy = () => {
        if (!current())
            return;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        caption.text = 'Copied';
        clearFeedback();
        feedback = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            feedback = 0;
            caption.text = 'Copy';
            return GLib.SOURCE_REMOVE;
        });
    };
    wire(control, copy, false);
    card._drawerButtons.push(control);
    return {control, copy};
}

function openButton(card, title, wire, action) {
    const control = button('andromeda-drawer-translate-open andromeda-drawer-answer-open',
        label(title, 'answer-button-label'), title);
    wire(control, action, false);
    card._drawerButtons.push(control);
    return control;
}

const AnswerCard = GObject.registerClass(
class AnswerCard extends St.Button {
    _init(kind, title, content, actionable = false) {
        super._init({
            style_class: `andromeda-drawer-result andromeda-drawer-dictionary andromeda-drawer-answer-${kind}`,
            reactive: actionable, can_focus: actionable, track_hover: actionable, x_expand: true,
            accessible_name: title, accessible_role: actionable ? Atk.Role.PUSH_BUTTON : Atk.Role.PANEL,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            child: content,
        });
        content.x_expand = true;
        content.x_align = Clutter.ActorAlign.FILL;
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._drawerButtons = actionable ? [this] : [];
    }

    vfunc_get_preferred_height(width) {
        const node = this.get_theme_node();
        const [, natural] = this.child.get_preferred_height(node.adjust_for_width(width));
        const [, height] = node.adjust_preferred_height(natural, natural);
        return [height, height];
    }
});

function timeCard(answer, wire, current) {
    const {title, subtitle, note, copy} = answer;
    const content = column();
    const card = new AnswerCard('time', `${title}, ${subtitle}`, content, true);
    const header = box('andromeda-drawer-result-content');
    header.add_child(iconCircle(new St.Icon({gicon: clockIcon, icon_size: 24})));
    const heading = column('', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    heading.add_child(cardLabel(title, 'word'));
    heading.add_child(cardLabel(subtitle, 'ipa'));
    header.add_child(heading);
    const action = copyButton(card, 'Copy time', copy, wire, current);
    header.add_child(action.control);
    wire(card, action.copy, false);
    content.add_child(header);
    content.add_child(label(note, 'answer-time-note'));
    content.add_child(cardLabel('Time zones on this computer', 'footer'));
    stableTree(content);
    return card;
}

function weatherIcon(info, size) {
    const icon = new St.Icon({icon_size: size, x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER});
    if (info && (info.get_icon_name() || info.get_symbolic_icon_name()))
        icon.gicon = weatherGicon(info);
    return icon;
}

function weatherCard(weather, app, wire, open) {
    const {answer, place, status} = weather;
    const name = answer?.name || (place ? placeName(place) : 'Weather');
    const content = column();
    const card = new AnswerCard('weather', name, content);
    const header = box('andromeda-drawer-result-content');
    header.add_child(weatherIcon(answer?.hours[0].info, 48));
    const heading = column('', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    header.add_child(heading);
    content.add_child(header);
    if (answer) {
        const current = answer.hours[0].temp;
        if (current)
            heading.add_child(cardLabel(current, 'word'));
        if (answer.subtitle)
            heading.add_child(cardLabel(answer.subtitle, current ? 'ipa' : 'word'));
        const facts = column('andromeda-drawer-answer-weather-facts', {y_align: Clutter.ActorAlign.CENTER});
        const {high, low, feels} = answer;
        if (high || low) {
            const range = high && low ? `High ${high} · Low ${low}` : high ? `High ${high}` : `Low ${low}`;
            facts.add_child(label(range, 'answer-weather-range'));
        }
        if (feels)
            facts.add_child(cardLabel(`Feels like ${feels}`, 'ipa'));
        if (facts.get_n_children())
            header.add_child(facts);
        else
            facts.destroy();

        content.add_child(new St.Widget({style_class: 'andromeda-drawer-answer-divider'}));
        const hours = box('andromeda-drawer-answer-weather-hours', {x_expand: true});
        hours.layout_manager.homogeneous = true;
        for (let i = 0; i < 6; i++) {
            const hour = answer.hours[i];
            const cell = column('andromeda-drawer-answer-weather-hour', {x_expand: true});
            hours.add_child(cell);
            if (!hour)
                continue;
            cell.add_child(cardLabel(hour.time, 'ipa'));
            cell.add_child(weatherIcon(hour.info, 32));
            if (hour.temp)
                cell.add_child(label(hour.temp, 'answer-weather-temperature'));
        }
        content.add_child(hours);
    } else {
        heading.add_child(cardLabel(name, 'word'));
        heading.add_child(cardLabel(status, 'ipa'));
    }
    if (app) {
        const actions = box('andromeda-drawer-translate-actions');
        actions.add_child(openButton(card, 'Open Weather', wire, () => open(() => app.activate())));
        content.add_child(actions);
    }
    if (answer)
        content.add_child(cardLabel(answer.attribution, 'footer'));
    stableTree(content);
    return card;
}

const WikipediaPhoto = GObject.registerClass(
class WikipediaPhoto extends St.Widget {
    _init() {
        super._init({style_class: 'andromeda-drawer-answer-photo', visible: false, clip_to_allocation: true,
            y_align: Clutter.ActorAlign.START});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._image = null;
        this._pixels = new Clutter.Actor({content_gravity: Clutter.ContentGravity.RESIZE_FILL});
        this.add_child(this._pixels);
        this.add_effect_with_name('wikipedia-photo-bounds', new RevealBounds());
        this._clip = new RoundedBoxClip(0, {local: true});
        this.add_effect_with_name('wikipedia-photo-clip', this._clip);
        const syncRadius = () => {
            if (!this.mapped)
                return;
            const node = this.get_theme_node();
            this._clip.setCornerRadii([St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT]
                .map(corner => node.get_border_radius(corner)));
        };
        this.connect('style-changed', syncRadius);
        this.connect('notify::mapped', syncRadius);
    }

    setImage(image) {
        if (!image || this._image === image)
            return;
        const {bytes, width, height, stride, alpha} = image;
        const photoHeight = Math.max(1, Math.round(Math.min(PHOTO_MAX_HEIGHT, PHOTO_WIDTH * height / width)));
        const content = St.ImageContent.new_with_preferred_size(width, height);
        if (!content.set_bytes(global.stage.context.get_backend().get_cogl_context(), bytes,
            alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888, width, height, stride))
            return;
        this._image = image;
        this._pixels.content = content;
        this.set_style(`height: ${photoHeight}px;`);
        this.show();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        if (!this._image)
            return;
        const {width, height} = this._image;
        const scale = Math.max(box.get_width() / width, box.get_height() / height);
        const w = Math.round(width * scale), h = Math.round(height * scale);
        const x = Math.round((box.get_width() - w) / 2), y = Math.round((box.get_height() - h) / 2);
        this._pixels.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h}));
    }
});

function wikiCard(answer, wire, current, open) {
    const {title, description, text, url} = answer;
    const content = column();
    const card = new AnswerCard('wikipedia', title, content, true);
    const body = box('andromeda-drawer-answer-wikipedia-body');
    const main = column('', {x_expand: true});
    const header = box('andromeda-drawer-result-content');
    header.add_child(iconCircle(label('W', 'answer-wikipedia-mark')));
    const heading = column('', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    heading.add_child(cardLabel(title, 'word'));
    if (description)
        heading.add_child(cardLabel(description, 'ipa'));
    header.add_child(heading);
    main.add_child(header);
    main.add_child(cardLabel(text, 'definition', {style_class:
        'andromeda-drawer-dictionary-definition andromeda-drawer-answer-wikipedia-extract'}));
    body.add_child(main);
    const photo = new WikipediaPhoto();
    photo.hide();
    body.add_child(photo);
    card._setPhoto = image => photo.setImage(image);
    content.add_child(body);

    const actions = box('andromeda-drawer-translate-actions');
    actions.add_child(copyButton(card, 'Copy Wikipedia answer', `${text}\n${url}`, wire, current).control);
    const activate = () => open(() =>
        Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1)));
    actions.add_child(openButton(card, 'Open in Wikipedia', wire, activate));
    card.get_action('StButton click gesture').connect('should-handle-sequence', (_gesture, event) => {
        const target = global.stage.get_event_actor(event);
        return !target || !actions.contains(target);
    });
    wire(card, activate, false);
    content.add_child(actions);
    content.add_child(cardLabel('Wikipedia · CC BY-SA 4.0', 'footer'));
    stableTree(content);
    return card;
}

function wikiStatus(text, wire) {
    const content = box('andromeda-drawer-result-content');
    content.add_child(iconCircle(label('W', 'answer-wikipedia-mark')));
    content.add_child(label(text, 'answer-button-label', {x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
    const card = new AnswerCard('wikipedia', text, stableTree(content), true);
    card.accessible_role = Atk.Role.PANEL;
    wire(card, () => {}, false);
    return card;
}

function wikiPrompt(wire, choose) {
    const title = 'Get answers from Wikipedia?';
    const content = box('andromeda-drawer-web-prompt');
    const row = new AnswerCard('wikipedia-prompt', title, content);
    const heading = column('', {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    heading.add_child(label(title, 'answer-prompt-title'));
    heading.add_child(label('What you search for is sent to Wikipedia', 'subtitle'));
    content.add_child(heading);
    for (const [caption, enabled] of [['Turn on', true], ['No thanks', false]]) {
        const control = button('andromeda-drawer-prompt-button', label(caption, 'answer-button-label'), caption);
        wire(control, () => choose(enabled), false);
        content.add_child(control);
        row._drawerButtons.push(control);
    }
    stableTree(content);
    return row;
}

export class DrawerAnswers {
    constructor(settings, interfaceSettings, changed, monitorScale) {
        this._settings = settings;
        this._interface = interfaceSettings;
        this._changed = changed;
        this._monitorScale = monitorScale;
        this._query = null;
        this._weatherCache = new Map();
        this._wikipedia = new Wikipedia();
        this._ownWeather = weatherClient;
        this._namedWeather = namedWeather;
        this._weatherApp = () => Shell.AppSystem.get_default().lookup_app('org.gnome.Weather.desktop');

        this._units = new Gio.Settings({schema_id: 'org.gnome.GWeather4'});
        this._units.connectObject('changed::temperature-unit', () => this._refreshDisplay(), this);
        this._interface.connectObject('changed::clock-format', () => this._refreshDisplay(), this);
    }

    get skipWebSuggestions() {
        return this._query?.timeQuestion;
    }

    get dictionaryQuery() {
        return this._query?.dictionaryQuery;
    }

    get hasBareTopic() {
        return this._query?.wiki?.bare;
    }

    // "time in tokyo" and "who is …" start with a program's name, but aren't commands.
    get isQuestion() {
        const query = this._query;
        return !!(query && (query.time || query.weather || query.wiki && !query.wiki.bare));
    }

    get hasLocalAnswer() {
        return !!(this._query?.time || this._query?.weather);
    }

    search(text) {
        const query = this._query = {text, sources: new Set(), time: null, weather: null, wiki: null, carousel: null};
        const now = GLib.DateTime.new_now_local();
        const client = this._ownWeather();
        const country = client?.hasLocation ? client.info.get_location()?.get_country() : null;
        const time = this._timeAnswer(text, now, country);
        // A time question stays on this computer, also half typed or with an unknown place.
        query.timeQuestion = !!time || timeQuestion(text);
        query.country = country;
        if (time && this._settings.get_boolean('drawer-time')) {
            query.time = time;
            if (time.kind === 'now')
                this._tick(query);
            return;
        }

        const weather = weatherQuestion(text);
        if (weather && this._settings.get_boolean('drawer-weather')) {
            if (weather.place) {
                const place = findPlace(weather.place, country);
                if (place?.location && (!weather.bare || place.sure))
                    this._searchWeather(query, place);
            } else if (client) {
                const sync = () => {
                    // A refresh keeps showing the last forecast.
                    query.weather = client.available && client.hasLocation && client.info.is_valid()
                        ? {info: client.info, answer: this._weatherAnswer(client.info, null)} : null;
                };
                const id = client.connect('changed', () => {
                    sync();
                    this._changed();
                });
                query.stopWeather = () => client.disconnect(id);
                sync();
                if (client.available && client.hasLocation && !client.loading)
                    client.update();
            }
        }
        // "what is space weather" isn't about a place.
        if (!query.timeQuestion && !query.weather)
            this._prepareWiki(query, !weather || weather.bare);
    }

    _timeAnswer(text, now, countryCode) {
        return timeAnswer(text, {now: now.to_unix(), localZone: now.get_timezone(),
            hour12: this._hour12, countryCode});
    }

    get _hour12() {
        return this._interface.get_string('clock-format') === '12h';
    }

    _weatherAnswer(info, place) {
        return weatherAnswer(info, place, this._hour12, GLib.DateTime.new_now_local());
    }

    _refreshDisplay() {
        const query = this._query;
        if (!query)
            return;
        if (query.time)
            query.time = this._timeAnswer(query.text, GLib.DateTime.new_now_local(), query.country);
        if (query.weather?.info) {
            const {info, place} = query.weather;
            query.weather = {...query.weather, answer: this._weatherAnswer(info, place)};
        }
        if (query.time || query.weather)
            this._changed();
    }

    _later(query, delay, run) {
        const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            query.sources.delete(source);
            run();
            return GLib.SOURCE_REMOVE;
        });
        query.sources.add(source);
        return source;
    }

    _tick(query) {
        const delay = Math.ceil((GLib.TIME_SPAN_MINUTE - GLib.get_real_time() % GLib.TIME_SPAN_MINUTE) / 1000);
        this._later(query, delay, () => {
            this._refreshDisplay();
            this._tick(query);
        });
    }

    _searchWeather(query, place) {
        const key = JSON.stringify([place.name, place.region, place.zone]);
        const now = GLib.get_monotonic_time();
        for (const [name, {expires}] of this._weatherCache) {
            if (expires <= now)
                this._weatherCache.delete(name);
        }
        const cached = this._weatherCache.get(key);
        if (cached) {
            this._weatherCache.delete(key);
            this._weatherCache.set(key, cached);
            query.weather = {place, info: cached.info, answer: this._weatherAnswer(cached.info, place)};
            return;
        }
        query.weather = {place, status: 'Getting the weather…'};
        this._later(query, NET_DELAY, () => {
            let timeout, info, id;
            const stop = (abort = true) => {
                if (query.sources.delete(timeout))
                    GLib.source_remove(timeout);
                if (id)
                    info.disconnect(id);
                if (abort)
                    info?.abort();
                query.stopWeather = null;
            };
            const finish = (ok, abort = false) => {
                stop(abort);
                if (ok) {
                    this._weatherCache.set(key, {info, expires: GLib.get_monotonic_time() + WEATHER_TTL});
                    if (this._weatherCache.size > 4)
                        this._weatherCache.delete(this._weatherCache.keys().next().value);
                    query.weather = {place, info, answer: this._weatherAnswer(info, place)};
                } else {
                    query.weather = {place, status: "Couldn't get the weather"};
                }
                this._changed();
            };
            query.stopWeather = stop;
            try {
                info = this._namedWeather(place.location);
                id = info.connect('updated', () => finish(info.is_valid()));
                timeout = this._later(query, 10000, () => finish(false, true));
                info.update();
            } catch {
                finish(false, true);
            }
        });
    }

    _prepareWiki(query, allowQuestion) {
        const question = wikipediaQuestion(query.text);
        const enabled = this._settings.get_boolean('drawer-wikipedia');
        if (question && !allowQuestion || !enabled && (!question || this._settings.get_boolean('drawer-wikipedia-asked')))
            return;
        const topic = question ? question.topic : bareTopic(query.text);
        if (!topic || !titleVariants(topic).length)
            return;
        const bare = !question;
        const wantsDictionary = question?.cue === 'what' && this._settings.get_boolean('drawer-dictionary');
        query.wiki = {topic, bare, enabled, allowed: !bare && !wantsDictionary, ready: false, answer: null, image: null};
        if (wantsDictionary)
            query.dictionaryQuery = parseDictionaryQuery(query.text) ? query.text : `define ${topic}`;
        if (enabled) {
            this._later(query, NET_DELAY, () => {
                query.wiki.ready = true;
                if (query.carousel)
                    this._maybeFetchCarouselWiki(query);
                else
                    this._fetchWiki(query);
            });
        }
    }

    async allowWikipedia(pending, blocked) {
        const query = this._query;
        try {
            await pending;
        } catch {
            return;
        }
        if (this._query !== query || blocked())
            return;
        query.wiki.allowed = true;
        query.wiki.blocked = blocked;
        this._fetchWiki(query);
        if (!query.wiki.enabled)
            this._changed();
    }

    async _fetchWiki(query, wiki = query.wiki) {
        if (!wiki.ready || !wiki.allowed || wiki.cancel || wiki.bare && query.weather || wiki.blocked?.())
            return;
        const cancellable = wiki.cancel = new Gio.Cancellable();
        const current = () => this._query === query && !cancellable.is_cancelled();
        try {
            let answer = null;
            try {
                answer = await this._wikipedia.search(wiki.topic, cancellable);
            } catch {
                // Wikipedia errors may contain the query URI.
            }
            if (!current())
                return;
            wiki.answer = answer;
            if (wiki.status)
                wiki.status = answer ? 'article' : 'failure';
            if (!answer && !wiki.status)
                return;
            this._changed();
            if (!answer?.thumbnail)
                return;
            const bytes = await this._wikipedia.thumbnail(answer.thumbnail, cancellable);
            if (!current() || !bytes)
                return;
            const scale = Math.max(St.ThemeContext.get_for_stage(global.stage).scale_factor, this._monitorScale());
            // The fit is square: twice the width keeps a tall portrait at least as wide as it's drawn.
            const image = await decodeImage(bytes, 2 * PHOTO_WIDTH * scale, cancellable, {mode: 'shrink'});
            if (current()) {
                wiki.image = image;
                this._changed();
            }
        } catch {
            // Keep a text answer if the image could not be loaded or decoded.
        } finally {
            if (wiki.status)
                wiki.cancel = null;
        }
    }

    _maybeFetchCarouselWiki(query) {
        const {carousel} = query;
        if (!query.wiki?.ready || !carousel || carousel.wiki.status !== 'idle')
            return;
        const {wiki} = carousel;
        wiki.automatic = true;
        wiki.status = 'loading';
        this._fetchWiki(query, wiki);
    }

    _definitionCarousel(query, definition, reuse, wire, canCopy, open, changed) {
        const row = reuse('dictionary', definition, () => {
            const wiki = {topic: definition.word, ready: true, allowed: true,
                status: 'idle', automatic: false, answer: null, image: null, cancel: null};
            const card = new DrawerDictionaryCard(definition, wire, canCopy);
            const pending = wikiStatus('Looking on Wikipedia…', wire);
            const mark = label('W', 'answer-wikipedia-mark', {accessible_role: Atk.Role.REDUNDANT_OBJECT});
            const row = new DrawerAnswerCarousel(card, pending, mark, wire, index => {
                if (index !== 1 || this._query !== query || !['idle', 'failure'].includes(wiki.status))
                    return;
                wiki.automatic = false;
                wiki.status = 'loading';
                this._fetchWiki(query, wiki);
            }, changed);
            query.carousel = {row, wiki, card: pending, status: 'idle'};
            row.connect('destroy', () => {
                wiki.cancel?.cancel();
                if (query.carousel?.row === row)
                    query.carousel = null;
            });
            return row;
        }, query);
        this._maybeFetchCarouselWiki(query);
        const carousel = query.carousel;
        const {wiki} = carousel;
        if (wiki.status !== carousel.status) {
            const previous = carousel.status;
            const status = carousel.status = wiki.status;
            if (status !== 'loading' || previous !== 'idle') {
                carousel.card = wiki.answer ? wikiCard(wiki.answer, wire, canCopy, open)
                    : wikiStatus(status === 'failure' ? "Couldn't get an article from Wikipedia" : 'Looking on Wikipedia…', wire);
                row.setWikipediaCard(carousel.card, status === 'loading');
                if (status === 'article' && wiki.automatic)
                    row.showWikipediaAutomatically();
            }
        }
        if (wiki.image)
            carousel.card._setPhoto(wiki.image);
        return row;
    }

    card(reuse, wire, definition, canCopy, activate, carouselChanged) {
        const query = this._query;
        if (!query)
            return definition ? reuse('dictionary', definition, () => new DrawerDictionaryCard(definition, wire, canCopy)) : null;
        const current = () => query === this._query;
        const open = action => {
            if (current())
                activate(action);
        };
        if (query.time)
            return reuse('time', JSON.stringify(query.time), () => timeCard(query.time, wire, current), query);
        if (query.weather) {
            const app = this._weatherApp();
            return reuse('weather', query.weather, () => weatherCard(query.weather, app, wire, open), app);
        }
        if (definition) {
            if (this._settings.get_boolean('drawer-wikipedia') && titleVariants(definition.word).length)
                return this._definitionCarousel(query, definition, reuse, wire, canCopy, open, carouselChanged);
            return reuse('dictionary', query.text, () => new DrawerDictionaryCard(definition, wire, canCopy));
        }
        const wiki = query.wiki;
        if (wiki?.answer) {
            const card = reuse('wikipedia', wiki.answer, () => wikiCard(wiki.answer, wire, current, open), query);
            card._drawerBareTopic = wiki.bare;
            card._setPhoto(wiki.image);
            return card;
        }
        if (wiki?.allowed && !wiki.enabled && !this._settings.get_boolean('drawer-wikipedia-asked')) {
            return reuse('wikipedia-prompt', '', () => wikiPrompt(wire, enabled => {
                if (!current())
                    return;
                this._settings.set_boolean('drawer-wikipedia-asked', true);
                this._settings.set_boolean('drawer-wikipedia', enabled);
            }), query);
        }
        return null;
    }

    clearDisabled() {
        if (!this._settings.get_boolean('drawer-wikipedia'))
            this._wikipedia.destroy();
        if (!this._settings.get_boolean('drawer-weather'))
            this._weatherCache.clear();
    }

    cancel() {
        const query = this._query;
        if (!query)
            return;
        this._query = null;
        for (const source of query.sources)
            GLib.source_remove(source);
        query.sources.clear();
        query.stopWeather?.();
        query.wiki?.cancel?.cancel();
        query.carousel?.wiki.cancel?.cancel();
        query.carousel?.row.stop();
    }

    destroy() {
        this.cancel();
        this._wikipedia.destroy();
        this._weatherCache.clear();
        this._units.disconnectObject(this);
        this._interface.disconnectObject(this);
    }
}
