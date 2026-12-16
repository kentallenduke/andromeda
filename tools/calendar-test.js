import {shellStyleTestApi} from './shell-style-test-utils.js';
import Gio from 'gi://Gio';
import './motion-test-utils.js';
import GLib from 'gi://GLib';
import System from 'system';
import {glanceTexts} from '../lib/glance.js';
import {glanceJoinTestApi} from './glance-test-utils.js';
import {sameDay} from '../lib/widgets/calendarData.js';
import {singleLineText} from '../lib/widgets/text.js';
import {plain} from './widget-test-utils.js';

// Exercise the sheet's data, focus and teardown without a display or D-Bus.
export function calendarTests(loadClass, assert) {
    class Signals {
        constructor() { this.signals = new Map(); this.nextId = 0; }
        connect(name, callback) {
            const id = ++this.nextId;
            this.signals.set(id, {name, callback});
            return id;
        }
        connect_after(name, callback) {
            const id = this.connect(name, callback);
            this.signals.get(id).after = true;
            return id;
        }
        connectObject(...args) {
            const owner = args.pop();
            for (let i = 0; i < args.length; i += 2)
                this.signals.get(this.connect(args[i], args[i + 1])).owner = owner;
        }
        disconnectObject(owner) {
            for (const [id, signal] of this.signals) {
                if (signal.owner === owner) this.disconnect(id);
            }
        }
        disconnect(id) { assert(this.signals.delete(id), 'disconnect each calendar signal once'); }
        emit(name, ...args) {
            const previous = this.emission;
            const emission = this.emission = {name, stopped: false};
            const signals = [...this.signals.values()].sort((a, b) => Number(!!a.after) - Number(!!b.after));
            for (const signal of signals) {
                if (signal.name === name && !emission.stopped)
                    signal.callback(this, ...args);
            }
            this.emission = previous;
            return emission.stopped;
        }
    }
    const stage = {key_focus: null};
    class Actor extends Signals {
        constructor(props = {}) {
            super();
            this.children = [];
            this.visible = true;
            this._mapped = true;
            this.opacity = 255;
            this.effects = new Map();
            this.clutter_text = {};
            Object.assign(this, props);
            if (this.layout_manager)
                this.layout_manager.actor = this;
            if (this.child)
                this.add_child(this.child);
        }
        alive() { assert(!this.destroyed, 'never touch a disposed calendar actor'); }
        get visible() { return this._visible; }
        set visible(value) {
            if (this._visible === value)
                return;
            this._visible = value;
            this.emit('notify::visible');
        }
        get mapped() { return this._mapped && this.visible && (!this.parent || this.parent.mapped); }
        add_child(child) { this.insert_child_at_index(child, this.children.length); }
        insert_child_at_index(child, index) {
            this.alive();
            assert(!child.parent, 'detach calendar before reparenting');
            this.children.splice(index, 0, child);
            child.parent = this;
            child.emit('parent-set', null);
            this.emit('child-added', child);
        }
        remove_child(child) {
            this.alive();
            const index = this.children.indexOf(child);
            assert(index >= 0, 'only remove an owned calendar child');
            this.children.splice(index, 1);
            child.parent = null;
            child.emit('parent-set', this);
        }
        get_children() { this.alive(); return [...this.children]; }
        get_n_children() { this.alive(); return this.children.length; }
        get_child_at_index(index) { this.alive(); return this.children[index]; }
        get_stage() { this.alive(); return stage; }
        get_parent() { this.alive(); return this.parent; }
        contains(child) { return this === child || this.children.some(actor => actor.contains(child)); }
        add_accessible_state() { this.stable = true; }
        has_style_class_name(name) { return (this.style_class || '').split(' ').includes(name); }
        add_style_class_name(name) { this.style_class = `${this.style_class || ''} ${name}`; }
        remove_style_class_name(name) {
            this.style_class = (this.style_class || '').split(' ').filter(part => part !== name).join(' ');
        }
        get_effect(name) { return this.effects.get(name); }
        show() { this.alive(); this.visible = true; }
        hide() { this.alive(); this.visible = false; }
        grab_key_focus() { this.alive(); stage.key_focus = this; }
        remove_transition(name) { this.alive(); assert(name === 'opacity', 'only fade opacity'); this.fade = null; }
        get_transition() { return null; }
        ease(params) {
            this.alive();
            assert(this.mapped, 'never ease an unmapped calendar view');
            assert(Object.keys(params).every(key => ['opacity', 'duration', 'mode', 'onComplete'].includes(key)),
                'calendar crossfade only changes opacity');
            assert(params.duration === 150, 'calendar crossfade lasts 150 ms');
            this.fade = params;
        }
        finish() {
            if (!this.fade)
                return;
            const fade = this.fade;
            this.fade = null;
            this.opacity = fade.opacity;
            fade.onComplete?.();
        }
        destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
        destroy() {
            this.alive();
            this.emit('destroy');
            assert(!this.fade, 'stop transitions before destroying calendar views');
            this.destroy_all_children();
            this.parent?.remove_child(this);
            this.signals.clear();
            this.destroyed = true;
        }
    }
    class Layout {
        attach(child) { this.actor.add_child(child); }
    }
    class Settings extends Signals {
        get_string() { return this.format || '24h'; }
        get_boolean(key) {
            assert(key === 'show-weekdate', 'read week numbers from stock calendar settings');
            return this.weekdate;
        }
    }
    class StockCalendar extends Actor {
        _update() {}
        setDate(date) {
            this.setDateCalls = (this.setDateCalls || 0) + 1;
            const selected = this._selectedDate;
            if (date.getFullYear() === selected.getFullYear() && date.getMonth() === selected.getMonth() &&
                date.getDate() === selected.getDate())
                return;
            this._selectedDate = date;
            this.dateChanges = (this.dateChanges || 0) + 1;
            this.emit('selected-date-changed');
        }
    }
    const settings = Object.assign(new Signals(), {enable_animations: true, high_contrast: false});
    const interfaceSettings = new Settings();
    const source = Object.assign(new Signals(), {isLoading: false,
        getEvents: start => [{id: 'calendar-event', summary: `Day ${start.getDate()}`, date: start, end: start}]});
    const glanceSource = new Signals();
    let glanceUsers = 0, focusOpens = 0, eventOpens = 0;
    const retainGlanceSource = () => {
        glanceUsers++;
        return {source: glanceSource, release: () => glanceUsers--};
    };
    const setGlance = (state, meetingLink = null) => {
        glanceSource.current = {state, meetingLink, ...glanceTexts(state, {formatTime: () => '15:00'})};
        glanceSource.emit('changed');
    };
    setGlance(null);
    const calendar = Object.assign(new StockCalendar({x_align: 'original-align'}), {
        _headerFormatWithoutYear: '%B', _headerFormat: '%B %Y', _selectedDate: new Date(),
        _settings: Object.assign(new Settings(), {weekdate: true}), _useWeekdate: true,
    });
    calendar._settings.connect('changed::show-weekdate', () => {
        calendar._useWeekdate = calendar._settings.get_boolean('show-weekdate');
        calendar._update();
    });
    const stockLayout = {};
    const parent = new Actor({layout_manager: stockLayout});
    const date = new Actor();
    const displays = new Actor();
    for (const actor of [date, calendar, displays])
        parent.add_child(actor);
    const area = new Actor({y_expand: false, y_align: 'original-area-align'});
    area.add_child(parent);
    const content = new Actor({layout_manager: {frozen: true}});
    content.add_child(area);
    const messageGroup = new Actor();
    const messageView = new Actor({child: new Actor({child: messageGroup})});
    const messageList = Object.assign(new Actor({child: messageView}), {_messageView: messageView});
    content.add_child(messageList);
    const notifications = new Signals();
    notifications.connect('notification-added', (_source, message) => messageGroup.add_child(message));
    const messageTray = Object.assign(new Signals(), {getSources: () => [notifications]});
    const box = new Actor({style_class: 'popup-menu-content'});
    box.add_child(content);
    const pointer = {_sourceAlignment: 0.5, setPosition() {}};
    const openedMeetings = [];
    let menuCloses = 0;
    const menu = Object.assign(new Signals(), {box, actor: new Actor(), _arrowAlignment: 0.5,
        _boxPointer: pointer, setSourceAlignment(value) { pointer._sourceAlignment = value; }, close() { menuCloses++; }});
    menu.actor.add_child(box);
    const quietFocus = new Function('GObject', 'St', `${plain('lib/quietFocus.js')}\nreturn quietFocus;`)({
        registerClass: klass => klass,
        signal_stop_emission_by_name(actor, name) {
            assert(actor.emission.name === name, 'stop the current focus signal');
            actor.emission.stopped = true;
        },
    }, {Widget: Actor, BoxLayout: Actor});
    let shadeConfigured = false;
    const configureShadeReveal = (configured, options) => {
        assert(configured === menu && options.fillBackground && !shadeConfigured,
            'the calendar opts into background fill once per enable');
        shadeConfigured = true;
        return {destroy() {
            assert(shadeConfigured, 'release the calendar reveal configuration once');
            shadeConfigured = false;
        }};
    };
    menu.actor.connectObject('notify::mapped', () => {}, menu);
    const info = {
        is_valid: () => true, get_conditions: () => '-', get_sky: () => undefined,
        get_value_temp: () => [false, undefined], get_value_apparent: () => [true, NaN],
        get_value_wind: () => [true, NaN], get_wind: () => undefined, get_humidity: () => 'Unknown',
        get_location: () => null, get_forecast_list: () => [],
    };
    const weather = Object.assign(new Signals(), {info, available: true, hasLocation: true, update() {}});
    const clocks = Object.assign(new Signals(), {_locations: [], _clock: new Signals(),
        _settings: new Settings(), _clocksApp: null});
    const dateMenu = {menu, _calendar: calendar, _date: date, _displaysSection: displays, _messageList: messageList,
        _weatherItem: {_weatherClient: weather}, _clocksItem: clocks,
        _eventsItem: Object.assign(new Signals(), {_eventSource: source, reactive: true,
            vfunc_clicked() { eventOpens++; },
            _formatEventTime() {
                return interfaceSettings.get_string() === '12h'
                    ? ' \u20073:00 PM \u2013 \u2007\u20073:30 PM  ' : ' \u200715:00 \u2013 \u2007\u200715:30  ';
            }})};
    const main = {panel: {statusArea: {dateMenu}}, sessionMode: Object.assign(new Signals(), {allowSettings: true}),
        getStyleVariant: () => 'dark', overview: new Signals(), modalCount: 0, messageTray,
        layoutManager: Object.assign(new Signals(), {monitors: []})};
    const theme = new Signals(), display = new Signals(), styled = new Set();
    let idle = null, nowUs = 0, idleWatch = false;
    const dispatch = () => {
        if (!idle())
            idle = null;
    };
    const warmGLib = {PRIORITY_LOW: 300, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
        get_monotonic_time: () => nowUs,
        idle_add(_priority, callback) { assert(!idle, 'one calendar warm-up source'); idle = callback; return 1; },
        source_remove() { assert(idle, 'remove a scheduled calendar warm-up'); idle = null; }};
    const monitor = {get_idletime: () => 1000,
        add_idle_watch_full() { idleWatch = true; return 1; }, remove_watch() { idleWatch = false; }};
    Actor.prototype.ensure_style = function () {
        this.alive();
        assert(!this.mapped, 'calendar warm-up styles only the unmapped tree');
        styled.add(this);
        nowUs += 500;
    };
    const warmup = new Function('GLib', 'Meta', 'St', 'Main', 'global',
        `${plain('lib/styleWarmup.js')}\nreturn {addStyleWarmup, WarmupOrder};`)(warmGLib,
        {IdleMonitorWatchFlags: {UNINHIBITABLE: 1}}, {Widget: Actor, ThemeContext: {get_for_stage: () => theme}},
        main, {stage, display, backend: {get_core_idle_monitor: () => monitor}});
    const style = shellStyleTestApi(main, {Settings: {get: () => settings}}, GLib);
    let watchedArea = null;
    const deferIconScales = actor => {
        assert(actor === area && actor.contains(calendar) && !watchedArea,
            'watch the calendar area after moving the calendar into the sheet');
        watchedArea = actor;
        return () => {
            assert(watchedArea === actor, 'release the calendar icon watch once');
            watchedArea = null;
        };
    };
    const {glanceJoinButton, syncGlanceJoinButton} = glanceJoinTestApi({
        Widget: Actor,
        Button: class extends Actor {
            constructor(props) { super({...props, child: new Actor({text: props.label})}); }
        },
    }, {BinLayout: Layout, ActorAlign: {CENTER: 2}}, {EllipsizeMode: {NONE: 0}});
    class TextRow extends Actor {}
    const Calendar = loadClass('features/calendar.js',
        ['Atk', 'Clutter', 'Gio', 'GLib', 'GWeather', 'Pango', 'Shell', 'St', 'Main', 'formatTime',
            'deferIconScales', 'addDeviceHairline', 'addSoftShadow', 'removeSoftShadow', 'weatherGicon', 'weatherCondition',
            'glanceFocusRing', 'retainGlanceSource', 'glanceJoinButton', 'syncGlanceJoinButton', 'openUri',
            'focusFeature', 'sameDay', 'singleLineText',
            'quietFocus', 'configureShadeReveal', 'global', 'TextRow', ...Object.keys(style), ...Object.keys(warmup)],
        [{StateType: {HORIZONTAL: 1}}, {Orientation: {VERTICAL: 1, HORIZONTAL: 0}, BoxLayout: Layout,
            BinLayout: Layout, GridLayout: Layout, ActorAlign: {START: 1, CENTER: 2},
            TextDirection: {RTL: 1}, AnimationMode: {EASE_OUT_QUAD: 1}},
        {Settings: class { constructor() { return interfaceSettings; } }}, GLib,
        {TemperatureUnit: {DEFAULT: 0}, SpeedUnit: {DEFAULT: 0}},
        {EllipsizeMode: {END: 1}}, {util_translate_time_string: text => text},
        {BoxLayout: Actor, Bin: Actor, Widget: Actor, Label: Actor, Icon: Actor, Button: Actor, ScrollView: Actor,
            PolicyType: {NEVER: 0, AUTOMATIC: 1}, Settings: {get: () => settings}},
        main, now => now.format('%H:%M'), deferIconScales, () => {},
        actor => actor.effects.set('andromeda-soft-shadow', true),
        actor => actor.effects.delete('andromeda-soft-shadow'), () => 'weather-icon',
        info => [info.get_conditions(), info.get_sky()].map(value => value?.trim() ?? '')
            .find(value => value && !['-', '–'].includes(value) && value.toLowerCase() !== 'unknown') ?? '',
        () => Object.assign(new Actor(), {queue_repaint() {}}), retainGlanceSource, glanceJoinButton, syncGlanceJoinButton,
        uri => openedMeetings.push([uri, menuCloses]),
        () => ({openSettings() { focusOpens++; }}), sameDay, singleLineText,
        quietFocus, configureShadeReveal, {stage}, TextRow, ...Object.values(style), ...Object.values(warmup)]);
    const feature = new Calendar({}, {});
    menu.actor._mapped = false;
    feature.enable();
    const drain = () => {
        for (let count = 0; idle; count++) {
            assert(count < 100, 'the calendar style walk finishes');
            dispatch();
        }
    };
    dispatch();
    assert(feature._styleWarmup.pending && styled.has(menu.actor), 'enable schedules a sliced walk of the whole popup');
    const dayButton = new Actor();
    calendar.add_child(dayButton);
    styled.clear();
    stage.key_focus = date;
    drain();
    const eventRow = feature._events.get_children()[0];
    assert(styled.has(menu.actor) && styled.has(dayButton) && styled.has(eventRow) && styled.has(feature._glanceTitle) &&
        stage.key_focus === date && !menu.actor.mapped && !feature._styleWarmup.pending,
    'changing the grid restarts the walk and warms the month, event and Up next actors without mapping or focusing');
    const message = new Actor(), newGroup = new Actor(), anotherMessage = new Actor();
    notifications.emit('notification-added', message);
    const burstIdle = idle;
    messageView.add_child(newGroup);
    notifications.emit('notification-added', anotherMessage);
    assert(burstIdle && idle === burstIdle && !styled.has(message), 'a stock message burst queues one idle walk');
    drain();
    assert([message, newGroup, anotherMessage].every(actor => styled.has(actor)),
        'the walk styles additions to both new and existing message groups');
    content.remove_child(messageList);
    const tray = new Actor();
    tray.add_child(messageList);
    const detachedMessage = new Actor();
    notifications.emit('notification-added', detachedMessage);
    assert(!idle, 'calendar warm-up ignores messages while the list is in the tray');
    tray.remove_child(messageList);
    content.add_child(messageList);
    assert(idle && !styled.has(detachedMessage), 'reattaching the stock list queues a walk');
    drain();
    assert(styled.has(detachedMessage), 'the walk styles messages that arrived in the tray');

    menu.isOpen = true;
    menu.actor._mapped = true;
    menu.emit('open-state-changed', true);
    assert(feature._events.get_children()[0] === eventRow, 'the first open keeps the prewarmed event actor');
    styled.clear();
    theme.emit('changed');
    drain();
    assert(!styled.size && feature._styleWarmup.pending, 'theme changes queue a fresh walk and mapped menus pause it');
    menu.isOpen = false;
    menu.actor._mapped = false;
    menu.emit('menu-closed');
    drain();
    assert(styled.has(dayButton) && styled.has(eventRow), 'closing after a theme change warms the menu again');
    styled.clear();
    source.emit('changed');
    assert(!idle, 'the same event content preserves the warmed rows');
    source.isLoading = true;
    source.emit('changed');
    drain();
    assert(eventRow.destroyed && styled.has(feature._events.get_children()[0]), 'new event content is warmed while closed');
    source.isLoading = false;
    source.emit('changed');
    drain();
    stage.key_focus = null;
    menu.actor._mapped = true;
    const currentWeather = feature._currentIcon.get_parent();
    assert(currentWeather instanceof TextRow && currentWeather.style_class === 'chromeos-calendar-current-weather',
        'the current weather header measures its stacked labels');
    assert(shadeConfigured && menu.actor.emit('key-focus-in'), 'the calendar root stops St\'s focus handler');
    const finish = () => { for (const view of Object.values(feature._views)) view.finish(); };
    const only = name => Object.entries(feature._views).every(([key, view]) => view.visible === (key === name)) &&
        feature._views[name].opacity === 255;
    assert(only('day') && content.layout_manager.frozen, 'start in Day without changing stock frozen layout');
    assert(watchedArea === area, 'enabling the calendar watches its icon tree');
    assert(feature._panel.has_style_class_name('chromeos-calendar-weeks'),
        'enable fits an already enabled week-number column');
    const beforeWeekSync = calendar._settings.connect('changed::show-weekdate', () => {
        assert(feature._panel.has_style_class_name('chromeos-calendar-weeks') !== calendar._useWeekdate,
            'week-number styling waits until normal stock settings handlers have rebuilt the calendar');
    });
    for (const enabled of [false, true]) {
        calendar._settings.weekdate = enabled;
        calendar._settings.emit('changed::show-weekdate');
        assert(calendar._useWeekdate === enabled &&
            feature._panel.has_style_class_name('chromeos-calendar-weeks') === enabled,
        'week-number styling follows live changes to stock calendar settings');
    }
    calendar._settings.disconnect(beforeWeekSync);
    assert(feature._temperature.text === '–' && feature._currentCondition.text === '–' &&
        feature._facts.every(label => label.text === '–') && !feature._highLow.visible,
    'invalid weather values display dashes and omit highs/lows');
    assert(feature._hours.every(cell => Object.values(cell).every(actor => !actor.visible)),
        'no forecasts leaves the hourly strip empty');
    assert(feature._events.get_children()[0].child.get_children()[1].get_children()[1].text ===
        '15:00 \u2013 15:30', 'event rows remove figure-space padding, collapse spaces and trim');
    const today = new Date(calendar._selectedDate);
    const event = {id: 'calendar-event', summary: 'Review', date: today, end: new Date(+today + 3600_000)};
    const card = feature._glanceCard;
    assert(feature._views.day.get_children()[2] === card && !card.visible && glanceUsers === 1,
        'the calendar builds one hidden card after its header divider');
    const soon = {kind: 'event-soon', event, minutes: 6};
    setGlance(soon);
    assert(card.visible && feature._glanceTitle.text === 'Review' &&
        feature._glanceStatus.text === 'In 6 min · 15:00' && feature._events.get_children().length === 0,
    'the card replaces the winning event list row today by ID');
    const {_glanceOpen: open, _glanceJoin: join} = feature;
    assert(!join.visible && !open.contains(join), 'the event action fills the card while Join is hidden');
    open.emit('clicked');
    assert(eventOpens === 1, 'the card reuses the calendar event action');
    const url = 'https://meet.google.com/abc-defg-hij';
    const closedBeforeJoin = menuCloses;
    setGlance(soon, url);
    assert(join.visible && join.can_focus && join.accessible_name === 'Join Review' && join.label === 'Join',
        'a link update reveals an independent, named Join button');
    join.emit('clicked');
    assert(openedMeetings.length === 1 && openedMeetings[0][0] === url &&
        openedMeetings[0][1] === closedBeforeJoin + 1 && eventOpens === 1,
    'Join closes the menu before launching the URI and leaves the calendar action alone');
    calendar.setDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1));
    assert(card.visible && feature._events.get_children().length === 0,
        "the card's event stays off another day's list too (a just-after-midnight event never shows twice)");
    calendar.setDate(today);
    setGlance({kind: 'focus', phase: 'short', minutes: 5, endTime: +today * 1000, fraction: 0.5});
    assert(card.visible && !join.visible && feature._glanceRing.visible && !feature._glanceAccent.visible &&
        feature._glanceTitle.text === 'Break · 5 min left' && feature._events.get_children().length === 1,
    'a break switches the card to its Focus ring and restores the event row');
    const row = feature._events.get_children()[0];
    setGlance({kind: 'focus', phase: 'short', minutes: 4, endTime: +today * 1000, fraction: 0.4});
    assert(feature._glanceTitle.text === 'Break · 4 min left' && feature._events.get_children()[0] === row,
        'a Focus minute updates the existing card without rebuilding event rows');
    open.emit('clicked');
    assert(focusOpens === 1, 'the Focus card opens Focus settings');
    setGlance(null);
    assert(!card.visible, 'the card hides when its state ends');

    const now = GLib.DateTime.new_now_local().to_unix();
    const forecasts = [1800, 3600, 5400, 9000, 12600, 16200, 19800].map((seconds, i) => ({
        get_value_update: () => [true, now + seconds],
        get_value_temp: () => [true, i === 2 ? NaN : 10 + i],
    }));
    info.get_forecast_list = () => [{get_value_update: () => [false, undefined]},
        {get_value_update: () => [true, NaN]}, ...forecasts];
    info.get_value_temp = () => [true, 12.6];
    info.get_value_apparent = () => [false, undefined];
    info.get_value_wind = () => [true, 8];
    info.get_wind = () => 'North / 8 km/h';
    info.get_humidity = () => '76%';
    weather.emit('changed');
    assert(feature._temperature.text === '13°' && feature._facts[1].text === '8 km/h' &&
        feature._facts[2].text === '76%' && feature._hours[0].time.text === 'Now' &&
        feature._hours[2].temperature.text === '–', 'weather updates format valid data and skip close forecasts');
    menu.actor._mapped = false;
    const oldEvent = feature._events.get_children()[0];
    interfaceSettings.format = '12h';
    interfaceSettings.emit('changed::clock-format');
    const updatedEvent = feature._events.get_children()[0];
    assert(!menu.isOpen && oldEvent.destroyed &&
        updatedEvent.child.get_children()[1].get_children()[1].text === '3:00 PM \u2013 3:30 PM',
    'event rows follow the interface clock format while the popup is closed');
    drain();
    assert(styled.has(updatedEvent), 'the reformatted event row is warmed before opening');
    menu.actor._mapped = true;
    assert(feature._hours[1].time.text === GLib.DateTime.new_from_unix_local(now + 1800).format('%-l %p').trim(),
        'forecast hours follow the interface clock format');

    const originalForecasts = info.get_forecast_list;
    info.get_forecast_list = () => [50, 56].map(value => ({
        get_value_update: () => [true, now], get_value_temp: () => [true, value],
    }));
    for (const [temperature, high, low] of [
        [[true, 57], 57, 50], [[true, 49], 56, 49],
        [[false, 99], 56, 50], [[true, NaN], 56, 50],
    ]) {
        info.get_value_temp = () => temperature;
        weather.emit('changed');
        assert(feature._highLow.visible && feature._high.text === `H ${high}\u00b0` &&
            feature._low.text === `L ${low}\u00b0`, 'highs/lows include only valid current temperatures');
    }
    info.get_value_temp = () => [true, 57];
    info.get_forecast_list = () => [];
    weather.emit('changed');
    assert(!feature._highLow.visible, 'current temperature alone does not show highs/lows');
    info.get_forecast_list = () => [{
        get_value_update: () => [true, GLib.DateTime.new_from_unix_local(now).add_days(1).to_unix()],
        get_value_temp: () => [true, 60],
    }];
    weather.emit('changed');
    assert(!feature._highLow.visible, 'forecasts for other days do not show today\'s highs/lows');
    info.get_forecast_list = originalForecasts;
    info.get_value_temp = () => [true, 12.6];
    weather.emit('changed');

    stage.key_focus = feature._weather;
    feature._weather.emit('clicked');
    assert(stage.key_focus === feature._weatherBack, 'keyboard Weather opener moves focus to Back');
    const staleFade = feature._views.weather.fade.onComplete;
    feature._showView('clocks');
    staleFade();
    finish();
    assert(only('clocks'), 'second switch wins over an interrupted fade');
    const selected = new Date();
    selected.setDate(selected.getDate() + 1);
    calendar.setDate(selected);
    finish();
    assert(only('day') && feature._selectedDay.text !== 'Today' &&
        feature._events.get_children()[0].child.get_children()[1].get_children()[0].text === `Day ${selected.getDate()}`,
    'selection returns to Day with the selected heading and event rows');
    for (const view of ['weather', 'clocks']) {
        feature._showView(view);
        finish();
        const changes = calendar.dateChanges;
        const calls = calendar.setDateCalls;
        calendar.setDate(new Date(selected));
        finish();
        assert(only('day') && calendar.dateChanges === changes && calendar.setDateCalls === calls + 1,
            `clicking the selected day from ${view} returns to Day even when stock emits nothing`);
    }
    const header = GLib.DateTime.new_now_local().format('%B %-d');
    assert(feature._date.text === header, 'date button always shows today');
    source.isLoading = true;
    source.emit('changed');
    assert(feature._events.get_children().length === 1 && feature._events.get_children()[0].child.text === 'No events',
        'a loading source cannot leave the previous selected-day rows stale');
    source.isLoading = false;
    stage.key_focus = feature._weather;
    feature._openDetails('weather', feature._weather);
    feature._weatherBack.emit('clicked');
    assert(stage.key_focus === feature._weather, 'Back returns keyboard focus to the Weather opener');
    finish();
    feature._right._mapped = false;
    feature._showView('weather');
    assert(only('weather') && !feature._views.weather.fade, 'unmapped columns switch directly');
    feature._right._mapped = true;
    settings.enable_animations = false;
    feature._showView('clocks');
    assert(only('clocks') && !feature._views.clocks.fade, 'animations off switches directly');
    settings.enable_animations = true;
    menu.emit('open-state-changed', false);
    menu.emit('open-state-changed', true);
    assert(only('day'), 'close and reopen reset to Day');

    clocks._locations = ['UTC', 'Asia/Kolkata', 'Pacific/Kiritimati'].map(zone => ({location: {
        get_timezone: () => GLib.TimeZone.new_identifier(zone), get_city_name: () => zone,
    }}));
    clocks._settings.emit('changed::locations');
    const rows = feature._clockRows.get_children();
    const previews = feature._clockPreviews.get_children();
    clocks._clock.emit('notify::clock');
    clocks._clock.emit('notify::timezone');
    assert(rows.length === 3 && previews.length === 2 &&
        feature._clockRows.get_children().every((row, i) => row === rows[i]),
    'clock ticks update all locations without rebuilding rows and preview only the first two');
    const local = GLib.DateTime.new_now_local();
    for (const labels of feature._clockLabels) {
        const there = GLib.DateTime.new_now(labels.location.get_timezone());
        const hours = (there.get_utc_offset() - local.get_utc_offset()) / GLib.TIME_SPAN_HOUR;
        const prefix = hours === 0 ? 'Same time' : `${hours > 0 ? '+' : ''}${hours} h`;
        assert(labels.offset.text.startsWith(`${prefix} · `), 'clock offsets preserve fractional hours');
    }

    main.sessionMode.allowSettings = false;
    main.sessionMode.emit('updated');
    feature._showView('weather');
    const abandoned = feature._views.weather.fade.onComplete;
    const watched = [...feature._signals];
    const retainedSetDate = calendar.setDate;
    const panel = feature._panel;
    const warmupHandle = feature._styleWarmup;
    assert(idle && warmupHandle.pending, 'disable has warm-up work to cancel');
    feature.disable();
    assert(!idle && !idleWatch && !theme.signals.size && !warmupHandle.pending,
        'disable removes the calendar work and theme connection before destroying its actors');
    assert(notifications.signals.size === 1, 'disable disconnects calendar notification watchers');
    assert(!shadeConfigured && !menu.actor.emit('key-focus-in') &&
        [...menu.actor.signals.values()].some(signal => signal.owner === menu),
    'disable restores stock focus handling, preserves stock signals and releases the reveal configuration');
    assert(!watchedArea, 'disable releases the calendar icon watch');
    assert(!glanceUsers && !glanceSource.signals.size, 'disable releases the calendar glance source and its signal');
    abandoned();
    assert(watched.every(([object, id]) => !object.signals.has(id)) && source.signals.size === 0 &&
        calendar._settings.signals.size === 1, 'disable disconnects owned signals and retains stock settings handlers');
    assert(!Object.hasOwn(calendar, 'setDate') && calendar.setDate === StockCalendar.prototype.setDate &&
        !panel.style_class.split(' ').includes('chromeos-calendar-weeks'),
    'disable restores the prototype setDate and removes week-number styling');
    const nextDay = new Date(selected);
    nextDay.setDate(nextDay.getDate() + 1);
    const calls = calendar.setDateCalls;
    retainedSetDate(nextDay);
    assert(calendar._selectedDate === nextDay && calendar.setDateCalls === calls + 1,
        'a retained setDate override calls stock without touching disposed views after disable');
    assert(calendar.get_parent() === parent && parent.get_children()[1] === calendar &&
        calendar.x_align === 'original-align' && calendar._headerFormatWithoutYear === '%B' &&
        parent.layout_manager === stockLayout && date.visible && !displays.visible &&
        !box.has_style_class_name('chromeos-calendar-menu') && !box.get_effect('andromeda-soft-shadow') &&
        menu._arrowAlignment === 0.5 && pointer._sourceAlignment === 0.5 &&
        !area.y_expand && area.y_align === 'original-area-align',
    'disable during an open fade restores the stock calendar and popup state');
    for (const visible of [true, false]) {
        main.sessionMode.allowSettings = true;
        displays.visible = visible;
        calendar._settings.weekdate = calendar._useWeekdate = false;
        feature.enable();
        assert(feature._styleWarmup.pending && idleWatch, 're-enable starts a fresh calendar walk');
        assert(shadeConfigured && menu.actor.emit('key-focus-in'), 're-enable reinstalls quiet focus and background fill');
        assert(!feature._panel.has_style_class_name('chromeos-calendar-weeks'),
            'enable leaves the standard grid unchanged when week numbers are off');
        feature.disable();
        assert(displays.visible === visible && !shadeConfigured && !menu.actor.emit('key-focus-in'),
            'disable restores visibility and stock focus');
    }

    const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const [, bytes] = root.resolve_relative_path('stylesheet.css').load_contents(null);
    const stylesheet = new TextDecoder().decode(bytes);
    const weatherRule = stylesheet.match(/\.chromeos-calendar-current-weather\s*\{([^}]*)\}/u)[1];
    assert(weatherRule.includes('-andromeda-row-min-height: 68px;') && !/(?:^|;)\s*min-height:/u.test(weatherRule),
        'the current weather header has a 68 px floor');
    const menuRule = stylesheet.match(/\.popup-menu-content\.chromeos-calendar-menu\s*\{([^}]*)\}/)?.[1];
    const panelRule = stylesheet.match(/\.chromeos-calendar-panel\s*\{([^}]*)\}/)?.[1];
    assert(menuRule && !/(?:^|;)\s*(?:(?:min|max)-)?(?:width|height)\s*:/.test(menuRule) &&
        /\bwidth:\s*660px\s*;/.test(panelRule) && /\bheight:\s*328px\s*;/.test(panelRule),
    'the fixed sheet sizes the popup while its content box can also hold stock notifications');
    print('Calendar: data validity, same-day selection, week numbers, fades, focus, clock ticks and teardown PASS');
}

if (Gio.File.new_for_path(System.programPath).equal(Gio.File.new_for_uri(import.meta.url))) {
    const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    calendarTests((path, names, values) => {
        const [, bytes] = root.resolve_relative_path(path).load_contents(null);
        const source = new TextDecoder().decode(bytes);
        return new Function(...names, source.slice(source.indexOf('export class '))
            .replace('export class ', 'return class '))(...values);
    }, (condition, message) => {
        if (!condition)
            throw new Error(message);
    });
}
