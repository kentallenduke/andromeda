import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {formatTime} from 'resource:///org/gnome/shell/misc/dateUtils.js';

import {wantsLightClass, connectShellStyle, disconnectShellStyle} from '../lib/shellStyle.js';
import {deferIconScales} from '../lib/deskIcon.js';
import {addDeviceHairline} from '../lib/hairline.js';
import {quietFocus} from '../lib/quietFocus.js';
import {configureShadeReveal} from '../lib/shadeReveal.js';
import {addSoftShadow, removeSoftShadow} from '../lib/softShadow.js';
import {weatherForecast} from '../lib/forecast.js';
import {weatherGicon} from '../lib/weather.js';
import {focusFeature} from '../lib/focusAvailability.js';
import {dismissGlance, glanceControls, glanceFocusRing, openGlanceAction, setGlanceCalendarArea} from '../lib/glanceActions.js';
import {retainGlanceSource, syncGlanceIcon, syncGlanceUrgency} from '../lib/glanceShell.js';
import {GlanceControlsLayout, GlanceSecondLayout} from '../lib/glanceLayout.js';
import {glanceCanOpen, glanceEvent} from '../lib/glance.js';
import {timedEvent} from '../lib/calendarEvent.js';
import {singleLineText} from '../lib/widgets/text.js';
import {weatherCondition} from '../lib/widgets/weather.js';
import {easeActor, STANDARD_ACCELERATE, STANDARD_DECELERATE} from '../lib/motion.js';
import {addStyleWarmup, WarmupOrder} from '../lib/styleWarmup.js';
import {TextRow} from '../lib/textLayout.js';

export class CalendarFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._signals = [];
        this._fadeSerial = 0;
        this._glanceEventId = null;
        this._openAlertId = null;
        this._glanceSnackbar = null;
        this._eventRows = [];
        this._dateMenu = Main.panel.statusArea.dateMenu;
        const menu = this._dateMenu;
        this._calendar = menu._calendar;
        this._parent = this._calendar.get_parent();
        const content = menu.menu.box.get_children().find(child => child.contains(this._parent));
        this._calendarArea = content.get_children().find(child => child.contains(this._parent));
        this._areaExpand = this._calendarArea.y_expand;
        this._areaAlign = this._calendarArea.y_align;
        this._calendarArea.y_expand = true;
        this._calendarArea.y_align = Clutter.ActorAlign.START;
        this._index = this._parent.get_children().indexOf(this._calendar);
        this._layout = this._parent.layout_manager;
        this._visibility = [menu._date.visible, menu._displaysSection.visible];
        this._headerFormat = this._calendar._headerFormatWithoutYear;
        this._calendarAlign = this._calendar.x_align;
        this._calendar._headerFormatWithoutYear = this._calendar._headerFormat;
        // CalendarColumnLayout measures only _date and _calendar, not our sheet.
        this._parent.layout_manager = new Clutter.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
        this._hadMenuClass = menu.menu.box.has_style_class_name('chromeos-calendar-menu');
        menu.menu.box.add_style_class_name('chromeos-calendar-menu');
        this._addedShadow = !menu.menu.box.get_effect('andromeda-soft-shadow');
        addSoftShadow(menu.menu.box);
        // Key focus and the reveal must not restyle the whole menu on each open.
        quietFocus(menu.menu.actor, this);
        this._shadeReveal = configureShadeReveal(menu.menu, {fillBackground: true});
        this._arrowAlignment = menu.menu._arrowAlignment;
        this._sourceAlignment = menu.menu._boxPointer._sourceAlignment;
        // BoxPointer mirrors only arrow alignment: keep it at 0 for the leading edge.
        const rtl = menu.menu.actor.text_direction === Clutter.TextDirection.RTL;
        menu.menu._arrowAlignment = 0;
        menu.menu.setSourceAlignment(rtl ? 1 : 0);
        menu.menu._boxPointer.setPosition(menu.menu.sourceActor, 0);

        this._panel = this._box('chromeos-calendar-panel', Clutter.Orientation.HORIZONTAL);
        this._parent.add_child(this._panel);
        this._parent.remove_child(this._calendar);
        this._calendar.x_align = Clutter.ActorAlign.CENTER;
        this._panel.add_child(this._stable(new St.Bin({
            style_class: 'chromeos-calendar-month', child: this._calendar,
        })));
        this._releaseIconScales = deferIconScales(this._calendarArea);
        this._panel.add_child(this._stable(new St.Widget({
            style_class: 'chromeos-calendar-column-divider', y_expand: true,
        })));
        this._right = this._stable(new St.Widget({
            style_class: 'chromeos-calendar-details', layout_manager: new Clutter.BinLayout(),
        }));
        this._panel.add_child(this._right);
        setGlanceCalendarArea(menu.menu, this._right, id => this._showAlert(id));
        this._views = {};
        for (const name of ['day', 'weather', 'clocks']) {
            const view = this._box(`chromeos-calendar-${name}-view`);
            view.x_expand = true;
            view.y_expand = true;
            this._right.add_child(view);
            this._views[name] = view;
        }
        this._buildDay();
        this._buildWeather();
        this._buildClocks();
        this._showView('day', false);

        this._styleWarmup = addStyleWarmup(menu.menu.actor, () => !menu.menu.isOpen, WarmupOrder.CALENDAR);
        const queueStyles = () => this._styleWarmup.queue();
        this._watch(menu.menu, 'menu-closed', () => {
            this._glanceSnackbar?.destroy();
            queueStyles();
        });
        this._watch(this._calendar, 'child-added', queueStyles);
        for (const actor of [this._glanceCard, this._glanceAccent, this._glanceRing, this._glanceFlight,
            this._glanceControls.actionButton, this._glanceControls.close, this._glanceSecond])
            this._watch(actor, 'notify::visible', queueStyles);

        const messageList = menu._messageList;
        const queueMessageStyles = () => {
            if (menu.menu.actor.contains(messageList))
                queueStyles();
        };
        this._watch(messageList, 'parent-set', queueMessageStyles);
        // Losing the last message shows the placeholder and hides Clear.
        for (const signal of ['child-added', 'child-removed', 'notify::empty'])
            this._watch(messageList._messageView, signal, queueMessageStyles);
        // An existing group can gain messages without adding a child to the view.
        const watchSource = source => source.connectObject('notification-added', queueMessageStyles, this);
        this._watch(Main.messageTray, 'source-added', (_tray, source) => watchSource(source));
        this._watch(Main.messageTray, 'source-removed', (_tray, source) => source.disconnectObject(this));
        for (const source of Main.messageTray.getSources())
            watchSource(source);

        this._weatherClient = menu._weatherItem._weatherClient;
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._watch(this._interfaceSettings, 'changed::clock-format', () => {
            this._syncWeather();
            this._updateClocks();
            this._syncEvents();
        });
        this._watch(this._weatherClient, 'changed', () => this._syncWeather());
        this._watch(this._calendar, 'selected-date-changed', () => {
            this._syncDate();
            queueStyles();
        });
        const calendar = this._calendar;
        const setDate = Object.getPrototypeOf(calendar).setDate;
        // stock: ui/calendar.js Calendar
        calendar.setDate = (...args) => {
            const result = setDate.apply(calendar, args);
            if (this._enabled)
                this._showView('day');
            return result;
        };
        const calendarSettings = calendar._settings;
        this._signals.push([calendarSettings, calendarSettings.connect_after('changed::show-weekdate',
            () => this._syncWeekdate())]);
        this._watch(menu.menu, 'open-state-changed', (_menu, open) => {
            if (this._openAlertId) {
                this._openAlertId = null;
                this._syncGlance();
            }
            this._showView('day', false);
            this._opener = null;
            if (open) {
                this._syncDate();
                if (Main.sessionMode.allowSettings)
                    this._weatherClient.update();
                this._updateClocks();
            }
        });
        connectShellStyle(() => this._syncStyle(), this);
        this._watch(St.Settings.get(), 'notify::enable-animations', () => {
            if (!St.Settings.get().enable_animations)
                this._showView(this._view, false);
        });
        this._watch(menu._clocksItem._settings, 'changed::locations', () => this._syncClocks());
        this._watch(menu._clocksItem._clock, 'notify::clock', () => {
            this._syncDateLabels();
            this._updateClocks();
        });
        this._watch(menu._clocksItem._clock, 'notify::timezone', () => this._updateClocks());
        this._watch(menu._clocksItem, 'notify::visible', () => this._syncClocks());
        this._watch(menu._eventsItem, 'notify::reactive', () => this._syncEvents());
        this._watch(Main.sessionMode, 'updated', () => this._syncSession());
        this._syncSession();
        this._calendar._update();
        this._syncWeekdate();
        this._glance = retainGlanceSource(this._settings);
        this._watch(this._glance.source, 'changed', () => this._syncGlance());
        this._syncGlance();
        this._syncDate();
        queueStyles();
    }

    _stable(actor) {
        // Hidden views and containers being rebuilt need a persistent accessible state.
        actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        return actor;
    }

    _box(styleClass, orientation = Clutter.Orientation.VERTICAL) {
        return this._stable(new St.BoxLayout({orientation, style_class: styleClass}));
    }

    _label(styleClass, text = '') {
        const label = new St.Label({style_class: styleClass, text, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        return this._stable(label);
    }

    _icon(styleClass, iconName = null) {
        return this._stable(new St.Icon({style_class: styleClass, icon_name: iconName,
            y_align: Clutter.ActorAlign.CENTER}));
    }

    _button(styleClass, child, callback) {
        child.x_expand = true;
        child.y_align = Clutter.ActorAlign.CENTER;
        const button = new St.Button({style_class: `chromeos-calendar-row ${styleClass}`,
            child, can_focus: true, x_expand: true});
        button.connectObject('clicked', callback, this);
        return button;
    }

    _divider() {
        const line = this._stable(new St.Widget({style_class: 'chromeos-calendar-divider'}));
        addDeviceHairline(line);
        return line;
    }

    _scroll(child) {
        // vfade: a row cut by the panel's bottom edge fades out instead of ending mid-line.
        return this._stable(new St.ScrollView({child, y_expand: true, x_expand: true,
            style_class: 'chromeos-calendar-scroll vfade', overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC}));
    }

    _columns(styleClass) {
        return this._stable(new St.Widget({style_class: styleClass,
            layout_manager: new Clutter.GridLayout({column_homogeneous: true})}));
    }

    _buildDay() {
        const day = this._views.day;
        const header = this._box('chromeos-calendar-date-weather', Clutter.Orientation.HORIZONTAL);
        const dateText = this._box('');
        this._weekday = this._label('chromeos-calendar-weekday chromeos-calendar-secondary');
        this._date = this._label('chromeos-calendar-date-label');
        dateText.add_child(this._weekday);
        dateText.add_child(this._date);
        header.add_child(this._button('chromeos-calendar-date', dateText,
            () => this._calendar.setDate(new Date())));
        const weatherBox = this._box('chromeos-calendar-weather-box', Clutter.Orientation.HORIZONTAL);
        this._weatherIcon = this._icon('chromeos-calendar-preview-icon');
        weatherBox.add_child(this._weatherIcon);
        const weatherText = this._box('chromeos-calendar-weather-text');
        weatherText.y_align = Clutter.ActorAlign.CENTER;
        this._temperature = this._label('chromeos-calendar-temperature');
        this._condition = this._label('chromeos-calendar-condition chromeos-calendar-secondary');
        weatherText.add_child(this._temperature);
        weatherText.add_child(this._condition);
        weatherBox.add_child(weatherText);
        weatherBox.add_child(this._icon('chromeos-calendar-chevron', 'pan-end-symbolic'));
        this._weather = this._button('chromeos-calendar-weather', weatherBox,
            () => this._openDetails('weather', this._weather));
        this._weather.x_expand = false;
        this._weather.accessible_name = 'Weather details';
        header.add_child(this._weather);
        day.add_child(header);
        day.add_child(this._divider());
        this._buildGlance(day);
        this._selectedDay = this._label('chromeos-calendar-day-label chromeos-calendar-secondary');
        this._dayHeading = this._stable(new St.Bin({style_class: 'chromeos-calendar-day-heading',
            child: this._selectedDay}));
        day.add_child(this._dayHeading);
        this._events = this._box('chromeos-calendar-events');
        this._eventsScroll = this._scroll(this._events);
        day.add_child(this._eventsScroll);
        this._clocksDivider = this._divider();
        day.add_child(this._clocksDivider);
        const clocksBox = this._box('', Clutter.Orientation.HORIZONTAL);
        this._clockPreviews = this._columns('chromeos-calendar-clock-previews');
        this._clockPreviews.x_expand = true;
        clocksBox.add_child(this._clockPreviews);
        clocksBox.add_child(this._icon('chromeos-calendar-chevron', 'pan-end-symbolic'));
        this._clocks = this._button('chromeos-calendar-clocks', clocksBox,
            () => this._openDetails('clocks', this._clocks));
        this._clocks.accessible_name = 'World clocks';
        day.add_child(this._clocks);
    }

    _buildGlance(day) {
        const row = this._box('chromeos-calendar-event-box', Clutter.Orientation.HORIZONTAL);
        // Horizontal boxes size themselves width-for-height, so centering would ignore the wrapped lines.
        row.request_mode = Clutter.RequestMode.HEIGHT_FOR_WIDTH;
        const lead = this._stable(new St.Widget({style_class: 'chromeos-calendar-glance-lead',
            layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER}));
        this._glanceAccent = this._stable(new St.Widget({style_class: 'chromeos-calendar-event-accent',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        this._glanceRing = glanceFocusRing('chromeos-calendar-glance-ring', () => this._glance.source.current.state?.fraction ?? 0);
        this._glanceRing.hide();
        this._glanceFlight = this._stable(new St.Icon({style_class: 'chromeos-calendar-glance-flight',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        this._glanceFlight.hide();
        lead.add_child(this._glanceAccent);
        lead.add_child(this._glanceRing);
        lead.add_child(this._glanceFlight);
        row.add_child(lead);
        const text = this._box('');
        text.x_expand = true;
        this._glanceTitle = this._label('chromeos-calendar-event-title');
        this._glanceStatus = this._label('chromeos-calendar-event-time');
        this._glanceStatus.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._glanceTitle.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.add_child(this._glanceTitle);
        text.add_child(this._glanceStatus);
        row.add_child(text);
        this._glanceOpen = this._button('chromeos-calendar-glance-open', row, () => {
            const {state} = this._glance.source.current;
            if (!glanceCanOpen(state))
                return;
            const {kind} = state;
            if (state.alert) {
                this._showAlert(this._openAlertId ? null : state.alert.id);
            } else if (kind === 'weather') {
                this._openDetails('weather', this._glanceOpen);
            } else if (kind === 'focus') {
                const focus = focusFeature(this._extension);
                if (focus) {
                    this._dateMenu.menu.close();
                    focus.openSettings();
                }
            } else {
                this._activate(this._dateMenu._eventsItem);
            }
        });
        this._glanceCard = this._box('chromeos-calendar-glance');
        this._glanceCard.hide();
        const main = this._stable(new St.Widget({style_class: 'chromeos-calendar-glance-main',
            layout_manager: new GlanceControlsLayout(true)}));
        main.add_child(this._glanceOpen);
        this._glanceControls = glanceControls(this._glanceCard, 'chromeos-calendar-glance-join', button => {
            const {source} = this._glance;
            const {action} = source.current;
            if (action?.label === 'Details') {
                this._showAlert(action.target);
            } else if (action?.label === 'Travel time') {
                openGlanceAction(action, {source, settings: this._settings, anchor: this._glanceCard, button, current: () => this._enabled});
            } else if (action) {
                this._dateMenu.menu.close();
                openGlanceAction(action);
            }
        }, () => {
            const focused = this._glanceControls.close.has_key_focus();
            const bar = dismissGlance(this._glance.source, this._glanceCard, this._right);
            if (bar) {
                this._glanceSnackbar = bar;
                bar.connect('destroy', () => { this._glanceSnackbar = null; });
                if (focused)
                    bar._button.grab_key_focus();
            }
        });
        main.add_child(this._glanceControls.slot);
        this._glanceCard.add_child(main);
        this._buildAlert();
        this._glanceSecond = this._stable(new St.Widget({style_class: 'chromeos-calendar-glance-second',
            layout_manager: new GlanceSecondLayout()}));
        this._glanceSecond.hide();
        this._glanceSecondIcon = this._icon('chromeos-calendar-glance-second-icon');
        this._glanceSecondTitle = this._label('chromeos-calendar-event-title');
        this._glanceSecondDetail = this._label('chromeos-calendar-event-time');
        this._glanceSecondDetail.x_expand = false;
        this._glanceSecondDetail.clip_to_allocation = true;
        this._glanceSecondDetail.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        for (const actor of [this._glanceSecondIcon, this._glanceSecondTitle, this._glanceSecondDetail])
            this._glanceSecond.add_child(actor);
        this._glanceCard.add_child(this._glanceSecond);
        day.add_child(this._glanceCard);
    }

    _buildAlert() {
        const body = this._box('chromeos-calendar-glance-alert');
        const paragraph = () => {
            const actor = this._label('');
            actor.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
                ellipsize: Pango.EllipsizeMode.NONE});
            body.add_child(actor);
            return actor;
        };
        this._alertWhat = paragraph();
        this._alertTodo = paragraph();

        const footer = this._box('chromeos-calendar-glance-alert-footer', Clutter.Orientation.HORIZONTAL);
        footer.add_child(this._label('chromeos-calendar-event-time', 'National Weather Service'));
        this._fullAlert = this._stable(new St.Button({style_class: 'chromeos-glance-join',
            label: 'Full alert', can_focus: true, y_align: Clutter.ActorAlign.CENTER}));
        this._fullAlert.child.ellipsize = Pango.EllipsizeMode.NONE;
        this._fullAlert.connectObject('clicked', () => {
            const {alert} = this._glance.source.current;
            this._dateMenu.menu.close();
            openGlanceAction({label: 'Full alert', target: alert.url});
        }, this);
        footer.add_child(this._fullAlert);
        body.add_child(footer);
        this._alertScroll = this._scroll(body);
        this._alertScroll.y_expand = false;
        this._alertScroll.hide();
        this._glanceCard.add_child(this._alertScroll);
    }

    _showAlert(id) {
        if (id && this._glance.source.current.alert?.id !== id)
            return;
        this._showView('day', false);
        this._openAlertId = id;
        this._syncGlance();
        if (id) {
            this._alertScroll.vadjustment.value = 0;
            this._fullAlert.grab_key_focus();
        } else {
            this._glanceControls.actionButton.grab_key_focus();
        }
    }

    _syncAlert({what, todo}) {
        if (this._alertWhat.text !== what)
            this._alertWhat.text = what;
        this._alertWhat.visible = !!what;
        // The service's text is escaped; only the heading is markup.
        if (this._alertTodo.text !== `What to do. ${todo}`)
            this._alertTodo.clutter_text.set_markup(`<b>What to do.</b> ${GLib.markup_escape_text(todo, -1)}`);
        this._alertTodo.visible = !!todo;
    }

    _syncGlance() {
        const current = this._glance.source.current;
        const {state, urgent, calendarTitle, calendarStatus, calendarStatusLead, calendarPlace, calendarIcon,
            calendarFullTitle, calendarFullStatus,
            secondary, secondaryTitle, secondaryDetail, secondaryIcon} = current;
        this._glanceCard.visible = !!state;
        this._glanceOpen.reactive = this._glanceOpen.can_focus = glanceCanOpen(state);
        const {alert} = current;
        if (this._openAlertId && (this._openAlertId !== alert?.id || !current.action))
            this._openAlertId = null;
        const expanded = !!this._openAlertId;
        this._glanceControls.sync(expanded ? {...current, action: null} : current);
        this._glanceSecond.visible = !!secondary && !expanded;
        this._alertScroll.visible = expanded;
        if (alert)
            this._glanceCard.add_style_class_name('has-alert');
        else
            this._glanceCard.remove_style_class_name('has-alert');
        this._dayHeading.visible = !expanded;
        this._clocks.visible = this._clocksDivider.visible = !expanded && this._hasClocks;
        this._eventsScroll.visible = !expanded && Main.sessionMode.allowSettings;
        if (expanded)
            this._syncAlert(alert);
        if (state) {
            const focus = state.kind === 'focus';
            const boarding = state.kind === 'boarding';
            const hotel = !!state.booking?.hotel;
            const place = singleLineText(calendarPlace);
            const detail = expanded ? current.widgetStatus : hotel ? calendarStatusLead : calendarStatusLead || calendarStatus;
            const oneLineStatus = !!place || hotel;
            const wrapTitle = !!alert || boarding || !!state.travel || !this._glanceOpen.reactive;
            this._glanceTitle.clutter_text.line_wrap = wrapTitle;
            this._glanceTitle.clutter_text.ellipsize = wrapTitle ? Pango.EllipsizeMode.NONE
                : state.kind === 'tomorrow' ? Pango.EllipsizeMode.START : Pango.EllipsizeMode.END;
            this._glanceStatus.clutter_text.line_wrap = !oneLineStatus;
            this._glanceStatus.clutter_text.ellipsize = oneLineStatus ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE;
            this._glanceStatus.opacity = urgent ? 255 : 209;
            for (const [actor, value] of [[this._glanceTitle, calendarTitle],
                [this._glanceStatus, detail && place ? `${detail} · ${place}` : detail || place]]) {
                const text = singleLineText(value);
                if (actor.text !== text)
                    actor.text = text;
                actor.visible = !!text;
            }
            const status = expanded ? detail : calendarFullStatus ??
                (hotel || calendarStatusLead || !place ? calendarStatus : `${calendarStatus} · ${place}`);
            const name = focus ? `${calendarTitle}, ${status}, Show Focus settings`
                : [calendarFullTitle ?? calendarTitle, status].filter(Boolean).join(', ');
            if (this._glanceOpen.accessible_name !== name)
                this._glanceOpen.accessible_name = name;
            this._glanceAccent.visible = !focus && !calendarIcon;
            this._glanceRing.visible = focus;
            this._glanceFlight.visible = !!calendarIcon;
            syncGlanceIcon(this._glanceFlight, calendarIcon);
            if (focus)
                this._glanceRing.queue_repaint();
        }
        syncGlanceUrgency(this._glanceCard, current);
        if (secondary) {
            syncGlanceIcon(this._glanceSecondIcon, secondaryIcon || 'x-office-calendar-symbolic');
            const titleFirst = secondary.kind === 'tomorrow' || secondary.kind === 'weather';
            this._glanceSecond.layout_manager.setTitleFirst(titleFirst);
            this._glanceSecondTitle.clutter_text.ellipsize = titleFirst ? Pango.EllipsizeMode.START : Pango.EllipsizeMode.END;
            for (const [label, value] of [[this._glanceSecondTitle, secondaryTitle], [this._glanceSecondDetail, secondaryDetail]]) {
                const text = singleLineText(value);
                if (label.text !== text)
                    label.text = text;
                label.visible = !!text;
            }
        }
        const id = state?.kind === 'phone-low' ? null : glanceEvent(state)?.id ?? null;
        if (this._glanceEventId !== id) {
            this._glanceEventId = id;
            this._syncEvents();
        }
    }

    _backRow(name, title) {
        const row = this._box('chromeos-calendar-back-row', Clutter.Orientation.HORIZONTAL);
        const back = this._button('chromeos-calendar-back',
            this._icon('chromeos-calendar-back-icon', 'go-previous-symbolic'), () => {
                this._showView('day');
                if (this._returnFocus && this._opener?.mapped)
                    this._opener.grab_key_focus();
                this._opener = null;
            });
        back.x_expand = false;
        back.y_align = Clutter.ActorAlign.CENTER;
        back.accessible_name = 'Back';
        row.add_child(back);
        row.add_child(title);
        this._views[name].add_child(row);
        return back;
    }

    _buildWeather() {
        const view = this._box('chromeos-calendar-weather-body');
        this._weatherCity = this._label('chromeos-calendar-view-title');
        this._weatherBack = this._backRow('weather', this._weatherCity);
        const current = this._stable(new TextRow({style_class: 'chromeos-calendar-current-weather',
            orientation: Clutter.Orientation.HORIZONTAL}));
        this._currentIcon = this._icon('chromeos-calendar-current-icon');
        current.add_child(this._currentIcon);
        const text = this._box('');
        text.x_expand = true;
        text.y_align = Clutter.ActorAlign.CENTER;
        this._currentTemperature = this._label('chromeos-calendar-current-temperature');
        this._currentCondition = this._label('chromeos-calendar-current-condition chromeos-calendar-secondary');
        text.add_child(this._currentTemperature);
        text.add_child(this._currentCondition);
        current.add_child(text);
        this._highLow = this._box('chromeos-calendar-high-low chromeos-calendar-secondary');
        this._highLow.y_align = Clutter.ActorAlign.CENTER;
        this._high = this._label('');
        this._low = this._label('');
        this._highLow.add_child(this._high);
        this._highLow.add_child(this._low);
        current.add_child(this._highLow);
        view.add_child(current);
        view.add_child(this._divider());
        const hourly = this._columns('chromeos-calendar-hourly');
        this._hours = [];
        for (let i = 0; i < 6; i++) {
            const column = this._box('chromeos-calendar-hour');
            column.x_expand = true;
            column.y_align = Clutter.ActorAlign.CENTER;
            const time = this._label('chromeos-calendar-hour-time chromeos-calendar-secondary');
            const icon = this._icon('chromeos-calendar-hour-icon');
            const temperature = this._label('chromeos-calendar-hour-temperature');
            for (const child of [time, icon, temperature]) {
                child.x_align = Clutter.ActorAlign.CENTER;
                column.add_child(child);
            }
            hourly.layout_manager.attach(column, i, 0, 1, 1);
            this._hours.push({time, icon, temperature});
        }
        view.add_child(hourly);
        view.add_child(this._divider());
        const facts = this._columns('chromeos-calendar-facts');
        this._facts = [];
        for (const [i, title] of ['Feels like', 'Wind', 'Humidity'].entries()) {
            const column = this._box('');
            column.x_expand = true;
            column.y_align = Clutter.ActorAlign.CENTER;
            column.add_child(this._label('chromeos-calendar-fact-label chromeos-calendar-secondary', title));
            const value = this._label('chromeos-calendar-fact-value');
            column.add_child(value);
            facts.layout_manager.attach(column, i, 0, 1, 1);
            this._facts.push(value);
        }
        view.add_child(facts);
        view.add_child(this._button('chromeos-calendar-open',
            this._label('', 'Open Weather'), () => this._openWeather()));
        this._views.weather.add_child(this._scroll(view));
    }

    _buildClocks() {
        const view = this._views.clocks;
        this._clocksBack = this._backRow('clocks', this._label('chromeos-calendar-view-title', 'World clocks'));
        view.add_child(this._divider());
        this._clockRows = this._box('chromeos-calendar-clock-rows');
        view.add_child(this._scroll(this._clockRows));
        this._openClocks = this._button('chromeos-calendar-open', this._label('', 'Open Clocks'),
            () => this._activate(this._dateMenu._clocksItem));
        view.add_child(this._openClocks);
    }

    _openDetails(name, opener) {
        const focus = global.stage.key_focus;
        this._returnFocus = focus === opener || !!(focus && opener.contains(focus));
        this._opener = opener;
        this._showView(name);
        if (this._returnFocus)
            (name === 'weather' ? this._weatherBack : this._clocksBack).grab_key_focus();
    }

    _showView(name, animate = true) {
        if (name !== 'day' && this._openAlertId) {
            this._openAlertId = null;
            this._syncGlance();
        }
        const previous = this._view;
        const serial = ++this._fadeSerial;
        // Finish an interrupted switch first; only the new pair may remain visible.
        for (const [key, view] of Object.entries(this._views)) {
            view.remove_transition('opacity');
            view.opacity = 255;
            view.visible = key === previous;
        }
        this._view = name;
        const incoming = this._views[name];
        incoming.show();
        if (!animate || previous === name || !previous || !this._right.mapped ||
            !St.Settings.get().enable_animations) {
            for (const [key, view] of Object.entries(this._views))
                view.visible = key === name;
            return;
        }
        incoming.opacity = 0;
        const outgoing = this._views[previous];
        easeActor(outgoing, {opacity: 0, duration: 150}, STANDARD_ACCELERATE);
        easeActor(incoming, {opacity: 255, duration: 150,
            onComplete: () => {
                if (!this._enabled || serial !== this._fadeSerial)
                    return;
                outgoing.hide();
                outgoing.opacity = 255;
            }}, STANDARD_DECELERATE);
    }

    // Reuse the hidden upstream section's click handler (launch app, close menu).
    _activate(item) {
        if (item.reactive)
            item.vfunc_clicked();
    }

    _openWeather() {
        this._dateMenu.menu.close();
        Main.overview.hide();
        this._weatherClient.activateApp();
    }

    _watch(object, signal, callback) {
        this._signals.push([object, object.connect(signal, callback)]);
    }

    _syncStyle() {
        const highContrast = St.Settings.get().high_contrast;
        for (const [styleClass, enabled] of [
            ['chromeos-calendar-light', !highContrast && wantsLightClass()],
            ['chromeos-calendar-high-contrast', highContrast],
        ]) {
            if (enabled)
                this._panel.add_style_class_name(styleClass);
            else
                this._panel.remove_style_class_name(styleClass);
        }
        this._styleWarmup.queue();
    }

    _syncWeekdate() {
        if (this._calendar._settings.get_boolean('show-weekdate'))
            this._panel.add_style_class_name('chromeos-calendar-weeks');
        else
            this._panel.remove_style_class_name('chromeos-calendar-weeks');
        this._styleWarmup.queue();
    }

    _syncSession() {
        this._syncStyle();
        this._dateMenu._date.hide();
        this._dateMenu._displaysSection.hide();
        // Upstream replaces the event source on every session update.
        if (this._source)
            this._source.disconnect(this._sourceSignal);
        this._source = this._dateMenu._eventsItem._eventSource;
        this._sourceSignal = this._source.connect('changed', () => this._syncEvents());
        this._syncWeather();
        this._syncClocks();
        this._syncEvents();
    }

    _syncDateLabels() {
        const now = GLib.DateTime.new_now_local();
        this._weekday.text = now.format('%A');
        this._date.text = now.format(Shell.util_translate_time_string('%B %-d'));
        const selected = this._calendar._selectedDate;
        const datetime = GLib.DateTime.new_from_unix_local(selected.getTime() / 1000);
        this._selectedDay.text = datetime.format('%F') === now.format('%F')
            ? 'Today' : datetime.format(Shell.util_translate_time_string('%A, %B %-d'));
    }

    _syncDate() {
        this._syncDateLabels();
        this._syncEvents();
    }

    _syncEvents() {
        const visible = Main.sessionMode.allowSettings;
        this._eventsScroll.visible = visible && !this._openAlertId;
        const clickable = this._dateMenu._eventsItem.reactive;
        const date = this._calendar._selectedDate;
        const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        const end = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
        // Clear the previous day even while the new day's source is loading.
        const events = visible && !this._source.isLoading ? this._source.getEvents(start, end) : [];
        const timed = start.toDateString() === new Date().toDateString()
            ? events.filter(event => timedEvent(event) && event.end > event.date) : [];
        const rows = events.filter(event => event.id !== this._glanceEventId)
            .map(event => {
                const time = this._eventTime(event, start, end);
                const overlaps = timed.includes(event) && timed.some(other =>
                    other !== event && other.date < event.end && event.date < other.end);
                return [event.summary || '', overlaps ? `${time} · overlaps` : time];
            });
        if (visible && events.length === 0)
            rows.push(['No events', null]);
        // Opening the stock menu selects today again. Keep the styled rows when their content matches.
        if (clickable === this._eventRowsClickable && rows.length === this._eventRows.length &&
            rows.every(([title, time], i) => title === this._eventRows[i][0] && time === this._eventRows[i][1]))
            return;
        this._eventRows = rows;
        this._eventRowsClickable = clickable;
        this._events.destroy_all_children();
        for (const [title, time] of rows) {
            if (time === null) {
                this._addEventRow(this._label('chromeos-calendar-event-title', title), clickable);
                continue;
            }
            const row = this._box('chromeos-calendar-event-box', Clutter.Orientation.HORIZONTAL);
            row.add_child(this._stable(new St.Widget({style_class: 'chromeos-calendar-event-accent',
                y_align: Clutter.ActorAlign.CENTER})));
            const text = this._box('');
            text.x_expand = true;
            text.add_child(this._label('chromeos-calendar-event-title', title));
            text.add_child(this._label('chromeos-calendar-secondary chromeos-calendar-event-time', time));
            row.add_child(text);
            this._addEventRow(row, clickable);
        }
        this._styleWarmup.queue();
    }

    _eventTime(event, start, end) {
        // The formatter reads _startDate/_endDate, which may still be null at login.
        const item = this._dateMenu._eventsItem;
        const day = Object.assign(Object.create(item), {_startDate: start, _endDate: end});
        return item._formatEventTime.call(day, event)
            .replace(/\u2007/g, '').replace(/ {2,}/g, ' ').trim();
    }

    _addEventRow(child, clickable) {
        const button = this._button('chromeos-calendar-event', child,
            () => this._activate(this._dateMenu._eventsItem));
        // :insensitive would fade the text when there's no Calendar app.
        button.track_hover = clickable;
        button.can_focus = clickable;
        this._events.add_child(button);
    }

    _temperatureText(info, apparent = false) {
        const [ok, value] = apparent ? info.get_value_apparent(GWeather.TemperatureUnit.DEFAULT)
            : info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
        return ok && Number.isFinite(value) ? `${Math.round(value)}°` : '–';
    }

    _conditionText(info) {
        // GWeather's sky is "Unknown" when the provider sends none (met.no at night).
        return weatherCondition(info) || '–';
    }

    _syncWeather() {
        const client = this._weatherClient;
        const info = client.info;
        this._weather.visible = Main.sessionMode.allowSettings && client.available &&
            client.hasLocation && !!info?.is_valid();
        this._styleWarmup.queue();
        if (!this._weather.visible) {
            if (this._view === 'weather')
                this._showView('day', false);
            return;
        }
        this._weatherIcon.gicon = weatherGicon(info);
        this._currentIcon.gicon = weatherGicon(info);
        this._temperature.text = this._currentTemperature.text = this._temperatureText(info);
        const condition = this._conditionText(info);
        this._condition.text = this._currentCondition.text = condition;
        // No condition from the provider: the temperature stands alone instead of over a dash.
        this._condition.visible = this._currentCondition.visible = condition !== '–';
        const location = info.get_location();
        this._weatherCity.text = location?.get_city_name() || location?.get_name() || 'Weather';
        const now = GLib.DateTime.new_now_local();
        const forecasts = weatherForecast(info, GWeather).map(entry =>
            ({...entry, datetime: GLib.DateTime.new_from_unix_local(entry.timestamp)}));
        const today = now.format('%F');
        const temperatures = [];
        for (const forecast of forecasts) {
            const [ok, value] = forecast.info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
            if (ok && Number.isFinite(value) && forecast.datetime.format('%F') === today)
                temperatures.push(value);
        }
        this._highLow.visible = temperatures.length > 0;
        if (temperatures.length) {
            const [ok, value] = info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
            if (ok && Number.isFinite(value))
                temperatures.push(value);
            this._high.text = `H ${Math.round(Math.max(...temperatures))}°`;
            this._low.text = `L ${Math.round(Math.min(...temperatures))}°`;
        }
        const hours = [];
        let last = 0;
        for (const forecast of forecasts) {
            if (forecast.timestamp < now.to_unix() || forecast.timestamp - last < 3600)
                continue;
            hours.push(forecast);
            last = forecast.timestamp;
            if (hours.length === 5)
                break;
        }
        const entries = hours.length ? [{info, datetime: null}, ...hours] : [];
        const format = this._interfaceSettings.get_string('clock-format') === '12h' ? '%-l %p' : '%H:%M';
        for (const [i, cell] of this._hours.entries()) {
            const entry = entries[i];
            for (const child of Object.values(cell))
                child.visible = !!entry;
            if (!entry)
                continue;
            cell.time.text = entry.datetime ? entry.datetime.format(format).trim() : 'Now';
            cell.icon.gicon = weatherGicon(entry.info, entry.icon);
            cell.temperature.text = this._temperatureText(entry.info);
        }
        this._facts[0].text = this._temperatureText(info, true);
        const [windOk, speed] = info.get_value_wind(GWeather.SpeedUnit.DEFAULT);
        const wind = info.get_wind();
        this._facts[1].text = windOk && Number.isFinite(speed) && wind && wind !== '-'
            ? wind.split(' / ').at(-1) : '–';
        const humidity = info.get_humidity();
        // GWeather has no raw humidity getter; its missing-data string has no digits.
        this._facts[2].text = typeof humidity === 'string' && /[0-9]/.test(humidity) ? humidity : '–';
    }

    _syncClocks() {
        const locations = this._dateMenu._clocksItem._locations.map(({location}) => location);
        this._hasClocks = Main.sessionMode.allowSettings && locations.length > 0;
        this._clocks.visible = this._clocksDivider.visible = !this._openAlertId && this._hasClocks;
        this._openClocks.visible = Main.sessionMode.allowSettings && !!this._dateMenu._clocksItem._clocksApp;
        if (!this._clocks.visible && this._view === 'clocks')
            this._showView('day', false);
        if (this._clockLocations?.length === locations.length &&
            locations.every((location, i) => location === this._clockLocations[i])) {
            this._updateClocks();
            return;
        }
        this._clockLocations = locations;
        this._clockRows.destroy_all_children();
        this._clockPreviews.destroy_all_children();
        this._clockLabels = [];
        for (const [i, location] of locations.entries()) {
            const city = location.get_city_name() || location.get_name() || '';
            const row = this._box('chromeos-calendar-clock', Clutter.Orientation.HORIZONTAL);
            const text = this._box('');
            text.x_expand = true;
            text.y_align = Clutter.ActorAlign.CENTER;
            text.add_child(this._label('chromeos-calendar-clock-city', city));
            const offset = this._label('chromeos-calendar-clock-offset chromeos-calendar-secondary');
            text.add_child(offset);
            row.add_child(text);
            const time = this._label('chromeos-calendar-clock-time');
            time.x_expand = false;
            row.add_child(time);
            this._clockRows.add_child(row);
            let previewTime = null, day = null;
            if (i < 2) {
                const column = this._box('');
                column.x_expand = true;
                column.add_child(this._label('chromeos-calendar-preview-city chromeos-calendar-secondary', city));
                const times = this._box('chromeos-calendar-preview-times', Clutter.Orientation.HORIZONTAL);
                previewTime = this._label('chromeos-calendar-preview-time');
                previewTime.x_expand = false;
                day = this._label('chromeos-calendar-preview-day chromeos-calendar-secondary');
                times.add_child(previewTime);
                times.add_child(day);
                column.add_child(times);
                this._clockPreviews.layout_manager.attach(column, i, 0, 1, 1);
            }
            this._clockLabels.push({location, time, offset, previewTime, day});
        }
        this._updateClocks();
        this._styleWarmup.queue();
    }

    _updateClocks() {
        const local = GLib.DateTime.new_now_local();
        const dateNumber = date => Date.UTC(date.get_year(), date.get_month() - 1, date.get_day_of_month());
        for (const labels of this._clockLabels ?? []) {
            const now = GLib.DateTime.new_now(labels.location.get_timezone());
            const days = Math.round((dateNumber(now) - dateNumber(local)) / 86400000);
            const hours = (now.get_utc_offset() - local.get_utc_offset()) / GLib.TIME_SPAN_HOUR;
            const offset = hours === 0 ? 'Same time' : `${hours > 0 ? '+' : ''}${hours} h`;
            labels.offset.text = `${offset} · ${days > 0 ? 'Tomorrow' : days < 0 ? 'Yesterday' : 'Today'}`;
            labels.time.text = formatTime(now, {timeOnly: true}).trim();
            if (labels.previewTime) {
                labels.previewTime.text = labels.time.text;
                labels.day.text = days === 0 ? '' : `${days > 0 ? '+' : ''}${days} day`;
            }
        }
    }

    disable() {
        this._styleWarmup.remove();
        disconnectShellStyle(this);
        this._enabled = false;
        this._releaseIconScales();
        ++this._fadeSerial;
        for (const view of Object.values(this._views))
            view.remove_transition('opacity');
        for (const [object, id] of this._signals)
            object.disconnect(id);
        for (const source of Main.messageTray.getSources())
            source.disconnectObject(this);
        this._glanceSnackbar?.destroy();
        this._glance.release();
        this._source.disconnect(this._sourceSignal);
        delete this._calendar.setDate;
        this._panel.remove_style_class_name('chromeos-calendar-weeks');
        this._calendar.get_parent().remove_child(this._calendar);
        this._calendar.x_align = this._calendarAlign;
        this._parent.insert_child_at_index(this._calendar, this._index);
        this._panel.destroy();
        this._parent.layout_manager = this._layout;
        this._calendar._headerFormatWithoutYear = this._headerFormat;
        this._calendar._update();
        this._dateMenu._date.visible = this._visibility[0];
        this._dateMenu._displaysSection.visible = this._visibility[1] && Main.sessionMode.allowSettings;
        this._shadeReveal.destroy();
        this._dateMenu.menu.actor.disconnectObject(this);
        if (this._addedShadow)
            removeSoftShadow(this._dateMenu.menu.box);
        if (!this._hadMenuClass)
            this._dateMenu.menu.box.remove_style_class_name('chromeos-calendar-menu');
        this._dateMenu.menu._arrowAlignment = this._arrowAlignment;
        this._dateMenu.menu.setSourceAlignment(this._sourceAlignment);
        this._dateMenu.menu._boxPointer.setPosition(this._dateMenu.menu.sourceActor, this._arrowAlignment);
        this._calendarArea.y_expand = this._areaExpand;
        this._calendarArea.y_align = this._areaAlign;
        for (const field of Object.keys(this))
            this[field] = null;
    }
}
