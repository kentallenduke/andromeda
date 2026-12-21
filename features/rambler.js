import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {copyPrivateText} from './clipboard.js';
import {clock, MIC, shortcutLabel, SpeechFeature} from './speechFeature.js';
import {openAudioDuck} from '../lib/audioDuckStore.js';
import {hasImFocus, insertText, isTerminal} from '../lib/insertText.js';
import {exportRamblerStatus, modelStatus} from '../lib/ramblerHelper.js';
import {markUsed} from '../lib/tipsUsage.js';

const SHORTCUT = 'rambler-shortcut';
const LANGUAGE = 'rambler-language';
const DETECT_LANGUAGE = 'rambler-detect-language';
const READY_NOTIFIED = 'rambler-ready-notified';
let activeRambler = null;

export function dictationContext(window) {
    const hadImFocus = hasImFocus();
    const [surrounding, cursor] = hadImFocus ? Main.inputMethod.getSurroundingText() : [null, null];
    const beforeCaret = typeof surrounding === 'string' && Number.isInteger(cursor)
        ? Array.from(surrounding).slice(0, cursor).join('') : null;
    return {window, beforeCaret, hadImFocus, terminal: isTerminal(window)};
}

export function dictationAvailable() {
    return activeRambler !== null;
}

export function dictationHasGrab(field, actor) {
    return activeRambler?._session.field === field && activeRambler._pill === actor;
}

export function setDictationField(field) {
    if (!activeRambler || activeRambler._field === field)
        return;
    if (activeRambler._field)
        activeRambler._session.dropField(activeRambler._field);
    activeRambler._field = field;
    Main.wm.allowKeybinding(SHORTCUT, Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP |
        (field.overview ? Shell.ActionMode.OVERVIEW : 0));
}

export function clearDictationField(field) {
    if (!field || !activeRambler || activeRambler._field !== field)
        return;
    activeRambler._clearField();
}

export function dropFieldDictation(field) {
    activeRambler?._session.dropField(field);
}

export function startFieldDictation() {
    const feature = activeRambler;
    if (feature?._field && feature._session.phase === 'idle' && !feature._helper.busy)
        feature._pressField({toggle: true, mask: 0, keycode: null, shortcut: dictationShortcutLabel()});
}

export function resumeFieldDictation(field) {
    activeRambler?._session.fieldReady(field);
}

export function dictationShortcutLabel(settings = activeRambler?._settings) {
    const accelerator = settings?.get_strv(SHORTCUT)[0] ?? '';
    const match = /^((?:<[A-Za-z0-9_]+>)*)([A-Za-z0-9_]+)$/u.exec(accelerator);
    if (!match)
        return '';
    const [, modifiers, key] = match;
    const order = ['Super', 'Ctrl', 'Alt', 'Shift'];
    const names = new Map([
        ['super', 'Super'], ['mod4', 'Super'],
        ['control', 'Ctrl'], ['primary', 'Ctrl'], ['ctrl', 'Ctrl'], ['ctl', 'Ctrl'],
        ['alt', 'Alt'], ['mod1', 'Alt'], ['shift', 'Shift'], ['shft', 'Shift'],
    ]);
    const parsed = [...modifiers.matchAll(/<([^>]+)>/gu)].map(([, modifier]) => names.get(modifier.toLowerCase()));
    if (parsed.includes(undefined))
        return '';
    return [...order.filter(name => parsed.includes(name)), key[0].toUpperCase() + key.slice(1)].join('+');
}

export function startDictation(context) {
    const feature = activeRambler;
    if (feature?._session.phase !== 'idle' || feature._helper.busy)
        return false;
    feature._monitor = context.window?.get_monitor() ?? global.display.get_current_monitor();
    feature._session.press({...context, toggle: true, mask: 0, keycode: null, shortcut: dictationShortcutLabel()},
        feature._microphoneMessage());
    markUsed(feature._settings, 'dictation');
    return true;
}

export class RamblerFeature extends SpeechFeature {
    constructor(extension, settings) {
        super(extension, settings);
        this._field = null;
        this._statusWatchers = new Set();
    }

    enable() {
        super.enable(SHORTCUT, this._helperLanguage(), {
            listening: toggle => this._show('Listening', {listening: true,
                subtitle: toggle ? 'Enter to type · Esc cancels' : 'Let go to type · Esc cancels'}),
            writing: () => this._show('Writing…', {working: true, icon: 'content-loading-symbolic'}),
            target: {
                phaseChanged: phase => {
                    if (phase === 'holding')
                        this._duck.duck();
                    else
                        this._duck.release();
                },
                isFocused: ({window}) => !!window && global.display.focus_window === window,
                insert: (text, {window}, onInserted, inputDeadline) => {
                    this._insertion = new Gio.Cancellable();
                    return insertText(text, {window, waitForImFocus: true, pasteFallback: false,
                        waitForSafeInput: true, inputDeadline, onInserted, cancellable: this._insertion});
                },
                cancelInsert: () => {
                    this._insertion?.cancel();
                    this._insertion = null;
                },
                copy: copyPrivateText,
                language: () => this._settings.get_string(LANGUAGE),
            },
        });
        this._settings.connectObject(`changed::${LANGUAGE}`, () => this._languageChanged(),
            `changed::${DETECT_LANGUAGE}`, () => this._languageChanged(), this);
        this._duck = openAudioDuck(this._mixer, clock.after);
        activeRambler = this;

        const feature = this;
        this._modelStatus = ['installing', 0];
        this._statusObject = exportRamblerStatus({
            get ModelStatus() {
                return feature._modelStatus;
            },
            Retry() {
                feature._prepare();
            },
        });
        this._prepare();
    }

    _press(event, binding) {
        if (this._session.phase !== 'idle' || this._helper.busy || (this._field && !this._field.ownsGrab()))
            return;
        const keys = {mask: binding.get_mask(), keycode: event.get_key_code(), shortcut: shortcutLabel(binding, event)};
        if (this._field) {
            this._pressField(keys);
            return;
        }
        const window = global.display.focus_window;
        const context = dictationContext(window);
        this._monitor = window?.get_monitor() ?? global.display.get_current_monitor();
        this._session.press({...context, ...keys}, this._microphoneMessage());
        markUsed(this._settings, 'dictation');
    }

    _pressField(keys) {
        const field = this._field;
        this._monitor = field.monitor;
        if (field.ready()) {
            const detect = field.detectLanguage && this._settings.get_boolean(DETECT_LANGUAGE);
            this._session.press({field, detect, terminal: false, hadImFocus: true, ...keys},
                this._microphoneMessage());
        } else {
            this._session.press({field}, 'Select something first');
        }
        markUsed(this._settings, 'dictation');
    }

    _clearField() {
        const field = this._field;
        this._field = null;
        Main.wm.allowKeybinding(SHORTCUT, Shell.ActionMode.NORMAL);
        this._session.dropField(field);
    }

    _prepare(changeLanguage = false) {
        if (this._preparePending)
            return;
        this._preparePending = true;
        this._setStatus(['installing', 0]);
        const sent = changeLanguage ? this._helper.restart({prepare: true}) : this._helper.send('prepare');
        if (!sent)
            this._setStatus(['engine-install-failed', 0]);
    }

    _helperLanguage() {
        const language = this._settings.get_string(LANGUAGE);
        // Only English needs a second model. The port also uses this configuration to time idle stops.
        return language === 'en' && this._settings.get_boolean(DETECT_LANGUAGE)
            ? {code: language, prepareTurbo: true, usingTurbo: false} : language;
    }

    _languageChanged() {
        const language = this._helperLanguage();
        if (language === this._helper.language)
            return;
        this._session.disable();
        this._helper.language = language;
        this._preparePending = false;
        this._prepare(true);
    }

    _helperEvent(event) {
        const status = modelStatus(event);
        if (status) {
            // The shared Settings conversion leaves the engine percentage at zero.
            if (status[0] === 'installing') {
                const value = event.event === 'progress' ? event.value : event.progress;
                if (Number.isFinite(value))
                    status[1] = Math.round(Math.max(0, Math.min(1, value)) * 100);
            }
            this._setStatus(status, event);
        }
        if (event.code === 'transcription-failed')
            console.warn('Andromeda Dictation: transcription failed');
        else if (event.code === 'download-failed')
            console.warn('Andromeda Dictation: model download failed');
        this._session.event(event);
    }

    _helperFailed() {
        this._setStatus([this._modelStatus[0] === 'downloading' ? 'download-failed' : 'engine-install-failed', 0]);
        this._session.helperFailed();
    }

    watchModelStatus(callback) {
        this._statusWatchers.add(callback);
        callback(this._modelStatus, this._modelBytes);
        return () => this._statusWatchers.delete(callback);
    }

    _setStatus(status, {bytes, total} = {}) {
        this._modelStatus = status;
        this._modelBytes = {bytes, total};
        this._statusObject?.emit_property_changed('ModelStatus', new GLib.Variant('(si)', status));
        if (status[0] !== 'installing' && status[0] !== 'downloading')
            this._preparePending = false;
        for (const callback of this._statusWatchers)
            callback(status, this._modelBytes);
        if (status[0] === 'ready' && !this._settings.get_boolean(READY_NOTIFIED)) {
            this._settings.set_boolean(READY_NOTIFIED, true);
            const source = this._readySource = new MessageTray.Source({title: 'Dictation', iconName: MIC});
            source.connectObject('destroy', () => { this._readySource = null; }, this);
            Main.messageTray.add(source);
            const label = dictationShortcutLabel();
            const notification = new MessageTray.Notification({source, title: 'Dictation is ready',
                body: label ? `Hold ${label} and speak.` : 'Pick Dictate in Drop-in and speak.',
                isTransient: false, urgency: MessageTray.Urgency.NORMAL});
            notification._andromedaSilent = true;
            source.addNotification(notification);
        }
    }

    disable() {
        if (this._field) {
            if (this._session.field !== this._field || this._session.phase !== 'holding')
                this._field.recording(false);
            this._clearField();
        }
        activeRambler = null;
        this._statusWatchers.clear();
        const source = this._readySource;
        this._readySource = null;
        source?.disconnectObject(this);
        source?.destroy();
        this._statusObject?.unexport();
        this._statusObject = null;
        this._preparePending = false;
        super.disable();
        this._duck?.disable();
        this._duck = null;
    }
}
