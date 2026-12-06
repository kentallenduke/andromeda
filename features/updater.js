import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Animation from 'resource:///org/gnome/shell/ui/animation.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stable, stableTree} from '../lib/a11y.js';
import {io} from '../lib/appColors.js';
import {NotificationCardContent, notificationDismissButton, notificationIconCircle,
    styleNotificationCardAction} from '../lib/notificationCardContent.js';
import {closeAnchoredPopup, openAnchoredPopup} from '../lib/popupMotion.js';
import {addSoftShadow, ShadowedBoxLayout} from '../lib/softShadow.js';
import {launchTips} from '../lib/tipsLauncher.js';
import {topBarRect} from '../lib/topBars.js';
import {readBuildCommit, runUpdateWorker, UpdateState, updateReceiveGate, updateWorkerAvailable} from '../lib/updateState.js';
import {updateChipView} from '../lib/updateView.js';
import {RUNNING_BUILD_PATH, RUNNING_BUILD_XML} from '../lib/updateSession.js';
import {animateChipLeave, box, canAnimateChip, easeChipWidth, label, prepareChipArrival, QuickShareChip,
    releaseChipWidth, scroll} from './quickSharePanelBase.js';

const ROLE = 'andromeda-updater';
const CHECK_INTERVAL = 60 * 60;
const TIPS_STARTUP_MS = 5000;
const vertical = Clutter.Orientation.VERTICAL;
const center = Clutter.ActorAlign.CENTER;
const unixTime = () => Math.floor(GLib.get_real_time() / 1e6);

// Locking drops the feature instance while the same Shell and worker keep running.
const sessions = new Map();

export class UpdaterFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._tipsWaits = new Map();
    }

    enable() {
        const {path} = this._extension;
        if (!sessions.has(path))
            sessions.set(path, {runningCommit: readBuildCommit(path),
                version: String(this._extension.metadata['version-name'] ?? this._extension.metadata.version ?? ''),
                firstCheckAt: unixTime() + 60});
        this._session = sessions.get(path);
        // Preferences can start after Meson has replaced build-info.json on disk.
        this._runningBuild = Gio.DBusExportedObject.wrapJSObject(RUNNING_BUILD_XML, {
            GetRunningBuild: () => [this._session.runningCommit ?? '', this._session.version],
        });
        this._runningBuild.export(Gio.DBus.session, RUNNING_BUILD_PATH);
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._initialize(cancellable).catch(error => {
            if (!cancellable.is_cancelled())
                logError(error, 'Andromeda updater could not start');
        });
    }

    async _initialize(cancellable) {
        if (updateWorkerAvailable())
            await runUpdateWorker('reconcile', {cancellable});
        if (cancellable.is_cancelled())
            return;
        const {path} = this._extension;
        const {enabled} = await updateReceiveGate(path, cancellable);
        if (cancellable.is_cancelled() || !enabled)
            return;

        if (!this._session.clearedLater) {
            this._settings.reset('update-later');
            this._session.clearedLater = true;
        }
        this._state = new UpdateState(snapshot => this._refresh(snapshot));
        const buildInfo = Gio.File.new_for_path(path).get_child('build-info.json');
        this._buildMonitor = buildInfo.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._buildMonitor.connectObject('changed', () => this._refresh(), this);
        this._settings.connectObject('changed::update-later', () => this._refresh(),
            'changed::update-auto-check', () => this._scheduleCheck(),
            'changed::update-last-check', () => this._scheduleCheck(), this);
        global.display.connectObject('in-fullscreen-changed', () => this._refresh(),
            'workareas-changed', () => this._queuePosition(), this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            this._refresh();
            this._queuePosition();
        }, this);
        Main.layoutManager.panelBox.connectObject('notify::height', () => this._queuePosition(), this);
        this._theme = St.ThemeContext.get_for_stage(global.stage);
        this._theme.connectObject('changed', () => this._queuePosition(), this);
        Main.overview.connectObject('showing', () => this._closeCard(false), this);
        this._refresh();
        await this._session.checking;
        if (!cancellable.is_cancelled())
            this._scheduleCheck();
    }

    _clearCheck() {
        if (this._checkSource)
            GLib.source_remove(this._checkSource);
        this._checkSource = 0;
    }

    _scheduleCheck() {
        this._clearCheck();
        const session = this._session;
        if (session.checking || !this._settings.get_boolean('update-auto-check'))
            return;
        // If the worker couldn't write the timestamp, wait an hour before retrying.
        const last = Math.max(this._settings.get_int64('update-last-check'), session.attemptedAt ?? 0);
        const due = session.firstCheckAt ?? last + CHECK_INTERVAL;
        this._checkSource = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            Math.max(1, Math.min(0xffffffff, due - unixTime())), () => {
                this._checkSource = 0;
                if (unixTime() < due) {
                    this._scheduleCheck();
                    return GLib.SOURCE_REMOVE;
                }
                const cancellable = this._cancellable;
                session.checking = runUpdateWorker('check', {cancellable}).catch(error => {
                    if (!cancellable.is_cancelled())
                        logError(error);
                }).finally(() => {
                    session.checking = null;
                    if (!cancellable.is_cancelled()) {
                        session.firstCheckAt = null;
                        session.attemptedAt = unixTime();
                        this._scheduleCheck();
                    }
                });
                return GLib.SOURCE_REMOVE;
            });
    }

    _refresh(snapshot = this._state.read()) {
        this._snapshot = snapshot;
        const {dismissedFailure, runningCommit} = this._session;
        this._view = updateChipView(snapshot, runningCommit, readBuildCommit(this._extension.path),
            {laterTarget: this._settings.get_string('update-later'), dismissedFailure});
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || monitor.inFullscreen || !this._view.chip.visible) {
            const animate = Boolean(monitor && !monitor.inFullscreen);
            this._closeCard(animate);
            this._removeChip(animate);
            return;
        }
        this._finishChipLeave?.();
        const arriving = !this._chip;
        if (arriving)
            this._createChip();
        this._syncChip(this._view.chip);
        if (arriving && canAnimateChip())
            this._animateChipArrival();
        if (this._cardOpen)
            this._syncCard();
    }

    _createChip() {
        const chip = this._chip = new QuickShareChip(0, '', true);
        chip._tooltipName = null;
        chip.container._andromedaOwnArrival = true;
        chip.accessible_role = Atk.Role.PUSH_BUTTON;
        chip.add_accessible_state(Atk.StateType.EXPANDABLE);
        chip.add_style_class_name('andromeda-share-chip');

        const pill = box({style_class: 'andromeda-share-chip-pill', y_align: center});
        this._chipIcon = new St.Icon({icon_size: 14, y_align: center});
        this._spinner = new Animation.Spinner(14, {hideOnStop: true});
        this._spinner.y_align = center;
        this._spinner.hide();
        pill.add_child(this._chipIcon);
        pill.add_child(this._spinner);

        const labels = stable(new St.Widget({layout_manager: new Clutter.BinLayout(), y_align: center}));
        this._chipWidthLabel = new St.Label({opacity: 0, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this._chipLabel = new St.Label({x_align: Clutter.ActorAlign.START, y_align: center,
            accessible_role: Atk.Role.REDUNDANT_OBJECT});
        for (const actor of [this._chipWidthLabel, this._chipLabel]) {
            actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            labels.add_child(actor);
        }
        pill.add_child(labels);
        chip.add_child(new St.Bin({child: pill}));
        stableTree(chip.container);

        const toggle = () => {
            if (!this._finishChipLeave) {
                if (this._cardOpen)
                    this._closeCard(true, true);
                else
                    this._openCard();
            }
            return Clutter.EVENT_STOP;
        };
        chip.connectObject('button-press-event', (_actor, event) =>
            event.get_button() === Clutter.BUTTON_PRIMARY ? toggle() : Clutter.EVENT_PROPAGATE,
        'touch-event', (_actor, event) =>
            event.type() === Clutter.EventType.TOUCH_BEGIN ? toggle() : Clutter.EVENT_PROPAGATE,
        'key-press-event', (_actor, event) =>
            [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(event.get_key_symbol())
                ? toggle() : Clutter.EVENT_PROPAGATE, this);
        const {statusArea, _rightBox} = Main.panel;
        const index = _rightBox.get_children().indexOf(statusArea.quickSettings.container);
        Main.panel.addToStatusArea(ROLE, chip, Math.max(0, index), 'right');
    }

    _syncChip({icon, label: text, accessibleName, widthReserve}) {
        if (icon !== this._shownIcon) {
            this._shownIcon = icon;
            const spinning = icon === 'spinner';
            this._chipIcon.visible = !spinning;
            if (spinning)
                this._spinner.play();
            else {
                this._spinner.stop();
                this._chipIcon.icon_name = icon;
            }
        }
        if (this._chipLabel.text !== text)
            this._chipLabel.text = text;
        if (this._chipWidthLabel.text !== widthReserve)
            this._chipWidthLabel.text = widthReserve;
        this._chipWidthLabel.visible = Boolean(widthReserve);
        if (this._chip.accessible_name !== accessibleName)
            this._chip.accessible_name = accessibleName;
        if (!this._arrivalPaint && this._chip._unclippedWidth !== undefined)
            this._growChip();
    }

    _animateChipArrival() {
        const chip = this._chip;
        prepareChipArrival(chip);
        this._arrivalPaint = global.stage.connect_after('after-paint', () => {
            this._cancelArrival();
            if (chip.mapped && canAnimateChip())
                this._growChip();
            else {
                releaseChipWidth(chip);
                this._showChip(chip);
            }
        });
        global.stage.queue_redraw();
    }

    _cancelArrival() {
        if (this._arrivalPaint)
            global.stage.disconnect(this._arrivalPaint);
        this._arrivalPaint = 0;
    }

    _growChip() {
        const chip = this._chip;
        const width = Math.round(chip.get_preferred_width(-1)[1]);
        if (chip._unclippedWidth === width && chip.container.get_transition('width'))
            return;
        chip._unclippedWidth = width;
        easeChipWidth(chip.container, width, finished => {
            if (this._chip !== chip || this._finishChipLeave || chip._unclippedWidth !== width)
                return;
            releaseChipWidth(chip);
            if (finished) {
                chip.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.LINEAR,
                    onStopped: () => this._showChip(chip)});
            } else {
                this._showChip(chip);
            }
        });
    }

    _showChip(chip) {
        if (this._chip !== chip || this._finishChipLeave)
            return;
        chip.opacity = 255;
        chip.setSensitive(true);
        chip.queue_relayout();
    }

    _removeChip(animate) {
        const chip = this._chip;
        if (!chip)
            return;
        if (this._finishChipLeave) {
            if (!animate)
                this._finishChipLeave();
            return;
        }
        this._cancelArrival();
        const finish = this._finishChipLeave = () => {
            this._chip = this._chipLabel = this._chipWidthLabel = this._chipIcon = this._spinner = null;
            this._finishChipLeave = this._shownIcon = null;
            chip.disconnectObject(this);
            chip.container.remove_all_transitions();
            chip.remove_all_transitions();
            releaseChipWidth(chip);
            chip.destroy();
        };
        const width = Math.round(chip.container.allocation.get_width());
        if (animate && width > 0 && chip.mapped && canAnimateChip())
            animateChipLeave(chip, width, finish);
        else
            finish();
    }

    _createCard() {
        const actor = stable(new ShadowedBoxLayout({orientation: vertical, visible: false, reactive: true,
            can_focus: true, x_expand: true, accessible_role: Atk.Role.PANEL, accessible_name: 'Andromeda update',
            style_class: 'andromeda-quick-share-panel andromeda-share-receive-panel'}));
        const surface = stable(new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true,
            style_class: 'andromeda-share-receive-card andromeda-notification-content-card'}));
        const icon = new St.Icon({style_class: 'andromeda-notification-app-icon'});
        const icons = notificationIconCircle(icon);
        const title = label('', 'message-title');
        const body = label('', 'message-body');
        const bodyBin = stable(new St.Bin({child: body, x_expand: true, clip_to_allocation: true}));
        const content = new NotificationCardContent(label('Andromeda', 'andromeda-notification-meta'),
            title, bodyBin, icons, {expandingBody: true, progressName: 'Andromeda update progress'});
        const layout = box({orientation: vertical, style_class: 'andromeda-share-receive-content', x_expand: true});
        const actions = box({style_class: 'andromeda-share-receive-actions', x_align: Clutter.ActorAlign.END});
        layout.add_child(content.box);
        layout.add_child(actions);
        surface.add_child(layout);
        surface.add_child(icons);
        // St.ScrollView takes only an StScrollable child.
        const scrollable = box({orientation: vertical, x_expand: true});
        scrollable.add_child(surface);
        const bodyScroll = scroll(scrollable);
        actor.add_child(bodyScroll);
        actor.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        addSoftShadow(actor, {radius: 36});

        actor.connectObject('captured-event', (_actor, event) => this._cardKeyPress(event), this);
        // Chrome tracking sets visibility on fullscreen exit. Keep the clickable card
        // inside the tracked actor so that only _openCard() can show it.
        const chrome = new Clutter.Actor({layout_manager: new Clutter.BinLayout()});
        chrome.add_child(actor);
        const monitor = Main.layoutManager.primaryMonitor;
        chrome.set_position(monitor.x, monitor.y);
        Main.layoutManager.addTopChrome(chrome, {trackFullscreen: true});
        this._card = {chrome, actor, surface, bodyScroll, title, body, icon, content, actions};
    }

    _syncCard() {
        const card = this._card;
        const view = this._view.card;
        if (card.title.text !== view.title)
            card.title.text = view.title;
        if (card.body.text !== view.body)
            card.body.text = view.body;
        const iconName = this._view.chip.icon === 'spinner' ? 'folder-download-symbolic' : this._view.chip.icon;
        if (card.icon.icon_name !== iconName)
            card.icon.icon_name = iconName;
        card.content.sync({progress: view.progress});

        const actionKey = JSON.stringify(view.actions);
        if (card.actionKey === actionKey)
            return;
        card.actionKey = actionKey;
        const focus = global.stage.get_key_focus();
        if (focus && (card.actions.contains(focus) || card.dismiss === focus))
            card.actor.grab_key_focus();
        card.actions.destroy_all_children();
        card.dismiss?.destroy();
        card.dismiss = null;
        for (const {id, label: text, primary, target} of view.actions) {
            if (id === 'dismiss') {
                card.dismiss = notificationDismissButton(text);
                card.dismiss.connect('clicked', () => this._activate(id));
                card.surface.add_child(card.dismiss);
                continue;
            }
            const button = new St.Button({label: text, style_class: 'notification-button', can_focus: true,
                y_align: center});
            styleNotificationCardAction(button, primary);
            button.connect('clicked', () => this._activate(id, target));
            card.actions.add_child(button);
        }
        if (view.actions.length === 3)
            card.actions.add_style_class_name('andromeda-notification-three-actions');
        else
            card.actions.remove_style_class_name('andromeda-notification-three-actions');
        this._queuePosition();
    }

    _openCard() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!this._view.card || !monitor || monitor.inFullscreen || Main.overview.visible)
            return;
        if (!this._card)
            this._createCard();
        const {actor} = this._card;
        this._syncCard();
        this._cardOpen = true;
        this._chip.add_accessible_state(Atk.StateType.EXPANDED);
        actor.can_focus = true;
        Shell.util_set_hidden_from_pick(actor, false);
        openAnchoredPopup(actor, 'top');
        this._positionCard();
        actor.grab_key_focus();
        actor.queue_relayout();
        if (!this._unredirectHeld) {
            global.compositor.disable_unredirect();
            this._unredirectHeld = true;
        }
        this._filter = Clutter.Event.add_filter(null, event => {
            if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.TOUCH_BEGIN].includes(event.type())) {
                const target = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...event.get_coords());
                if (!target || (!actor.contains(target) && !this._chip.contains(target)))
                    this._closeCard();
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _cardKeyPress(event) {
        if (!this._cardOpen || event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        if (key === Clutter.KEY_Escape) {
            this._closeCard(true, true);
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab) {
            const {actor, surface} = this._card;
            const focus = global.stage.get_key_focus();
            const backward = key === Clutter.KEY_ISO_Left_Tab ||
                Boolean(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
            surface.navigate_focus(focus === actor ? null : focus,
                backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _queuePosition() {
        if (!this._cardOpen || this._positionSource)
            return;
        this._positionSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._positionSource = 0;
            this._positionCard();
            return GLib.SOURCE_REMOVE;
        });
    }

    _positionCard() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;
        const {chrome, actor, actions, bodyScroll} = this._card;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const bar = topBarRect(monitor.index);
        const node = actor.get_theme_node();
        const gap = Math.round(node.get_length('-andromeda-share-panel-gap'));
        const padding = actions.get_parent().get_theme_node().get_horizontal_padding();
        const actionWidth = actions.get_preferred_width(-1)[1] + padding;
        const width = Math.round(Math.min(Math.max(actionWidth, node.get_length('-andromeda-share-panel-width')),
            Math.max(1, area.width - 2 * gap)));
        const y = Math.round(Math.max(area.y, bar ? bar.y + bar.height : area.y) + gap);
        const height = Math.max(1, area.y + area.height - gap - y);
        chrome.show();
        chrome.width = width;
        bodyScroll.set_style(`max-height: ${height / this._theme.scale_factor}px;`);
        chrome.set_position(Math.round(area.x + area.width - width - gap), y);
    }

    _releaseUnredirect() {
        if (this._unredirectHeld)
            global.compositor.enable_unredirect();
        this._unredirectHeld = false;
    }

    _closeCard(animate = true, returnFocus = false) {
        if (!this._card)
            return;
        const {actor} = this._card;
        const wasOpen = this._cardOpen;
        this._cardOpen = false;
        if (wasOpen) {
            this._chip?.remove_accessible_state(Atk.StateType.EXPANDED);
            if (this._filter)
                Clutter.Event.remove_filter(this._filter);
            this._filter = 0;
            if (this._positionSource)
                GLib.source_remove(this._positionSource);
            this._positionSource = 0;
            const focus = global.stage.get_key_focus();
            if (focus && actor.contains(focus))
                global.stage.set_key_focus(returnFocus && this._chip?.mapped ? this._chip : null);
            Shell.util_set_hidden_from_pick(actor, true);
            actor.can_focus = false;
            actor.queue_relayout();
        }
        if (!animate) {
            actor.remove_all_transitions();
            actor.hide();
            this._releaseUnredirect();
        } else if (wasOpen) {
            closeAnchoredPopup(actor, 'top', () => this._releaseUnredirect());
        }
    }

    _activate(id, target) {
        if (!this._cardOpen)
            return;
        if (id === 'dismiss') {
            this._session.dismissedFailure = {target: this._snapshot.target, failedAt: this._snapshot.failedAt};
            this._refresh();
        } else if (id === 'later') {
            const hideTarget = this._snapshot.phase === 'available' && this._view.card.actions.some(action => action.id === 'start');
            const {runningCommit} = this._session;
            const buildCommit = hideTarget ? readBuildCommit(this._extension.path) : null;
            const logoutPending = Boolean(runningCommit && buildCommit && runningCommit !== buildCommit);
            this._closeCard(true, !hideTarget || logoutPending);
            if (hideTarget)
                this._settings.set_string('update-later', this._snapshot.target);
        } else if (id === 'whats-new' || id === 'about') {
            this._closeCard();
            if (id === 'whats-new')
                this._openWhatsNew();
            else
                this._openAbout();
        } else if (id === 'logout') {
            this._closeCard();
            const actions = SystemActions.getDefault();
            if (actions.canLogout) {
                actions.activateLogout();
            } else {
                // Quick Settings uses the session manager directly when Shell hides Sign out.
                Main.overview.hide();
                actions._session.LogoutAsync(0).catch(logError);
            }
        } else {
            const cancellable = this._cancellable;
            runUpdateWorker(id, {target, cancellable}).then(ok => {
                if (!ok && !cancellable.is_cancelled())
                    this._refresh();
            }).catch(error => {
                if (!cancellable.is_cancelled())
                    logError(error);
            });
        }
    }

    _openAbout() {
        this._settings.set_string('prefs-initial-page', 'about');
        this._extension.openPreferences();
    }

    async _openWhatsNew() {
        let process;
        try {
            process = launchTips(this._extension.path, '--whats-new');
        } catch (error) {
            logError(error, 'Andromeda Explore could not launch');
            return;
        }

        const deadline = GLib.get_monotonic_time() + TIPS_STARTUP_MS * 1000;
        const cancellable = new Gio.Cancellable();
        const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIPS_STARTUP_MS, () => {
            this._tipsWaits.delete(cancellable);
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });
        this._tipsWaits.set(cancellable, source);
        try {
            await io(process, 'wait_check_async', 'wait_check_finish', cancellable);
        } catch (error) {
            if (!cancellable.is_cancelled() && GLib.get_monotonic_time() < deadline) {
                logError(error, 'Andromeda Explore could not launch');
                this._openAbout();
            }
        } finally {
            if (this._tipsWaits.delete(cancellable))
                GLib.source_remove(source);
        }
    }

    disable() {
        this._runningBuild?.unexport();
        this._runningBuild = null;
        this._cancellable?.cancel();
        this._clearCheck();
        for (const [cancellable, source] of this._tipsWaits) {
            GLib.source_remove(source);
            cancellable.cancel();
        }
        this._tipsWaits.clear();
        this._settings.disconnectObject(this);
        this._theme?.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._buildMonitor?.disconnectObject(this);
        this._buildMonitor?.cancel();
        this._buildMonitor = null;
        this._state?.destroy();
        this._state = null;
        this._closeCard(false);
        this._card?.chrome.destroy();
        this._card = null;
        this._removeChip(false);
        // The user's systemd unit keeps running across extension teardown and screen lock.
    }
}
