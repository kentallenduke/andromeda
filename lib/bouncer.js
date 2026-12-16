import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Pango from 'gi://Pango';

import {PasswordShapes} from '../features/passwordShapes.js';
import {destroyFromStockParent, stable, holdStable} from './a11y.js';
import {addWallpaperBlur, removeWallpaperBlur} from './wallpaperBlur.js';

import {BouncerFingerprint} from './bouncerFingerprint.js';
import {greeterTint} from './greeterTheme.js';
import {BOUNCER_DIM, LIGHT_SHEET_ALPHA} from './lockCurtain.js';
import {linearized} from './material-color-utilities/utils/color_utils.js';
import {addSoftShadow, removeSoftShadow} from './softShadow.js';

export const ENTER_PASSWORD = 'Enter password';

// Balance the rows below the field above the title, keeping the visible pair centered.
class BouncerBalance extends St.Widget {
    static {
        GObject.registerClass(this);
    }

    _init(prompt) {
        super._init();
        this._prompt = prompt;
        const relayout = () => this.queue_relayout();
        const watch = row => {
            if (!this._rows().includes(row))
                return;
            row.connectObject('notify::visible', relayout, this);
            if (row === prompt._message)
                row.connectObject('notify::text', relayout, this);
            relayout();
        };
        for (const row of this._rows())
            watch(row);
        prompt._inputWell.connectObject('child-added', (_well, row) => watch(row),
            'child-removed', (_well, row) => {
                row.disconnectObject(this);
                relayout();
            }, this);
    }

    _rows() {
        const children = this._prompt._inputWell.get_children();
        return children.slice(children.indexOf(this._prompt._mainBox) + 1);
    }

    vfunc_get_preferred_height(forWidth) {
        if (this._prompt._chromeosKeypad?.visible)
            return [0, 0];
        let minHeight = 0, natHeight = 0;
        for (const row of this._rows()) {
            // The caps warning eases its own height with no signal to watch, so it stays out.
            if (!row.visible || row === this._prompt._chromeosKeypad ||
                row === this._prompt._capsLockWarningLabel)
                continue;
            const [min, nat] = row.get_preferred_height(forWidth);
            minHeight += min;
            natHeight += nat;
        }
        return [minHeight, natHeight];
    }
}

export function hideCancelButton(prompt) {
    prompt.cancelButton.set({opacity: 0, reactive: false, can_focus: false});
}

// Keep the stock AuthPrompt, entries, messages and authentication controls. Both the
// lock screen and greeter dress these same wells; the lock screen also has an optional keypad.
export function dressBouncerPrompt(prompt, {card = true, blur = true, palette, fingerprint = false} = {}) {
    if (prompt._chromeosTitle)
        return;
    prompt._chromeosAccessible = [prompt, prompt._userWell, prompt._inputWell,
        prompt._mainBox, prompt._entryArea, prompt.cancelButton].map(holdStable);
    // St.BoxLayout keeps its own layout manager, so the card's two halves come from turning
    // the prompt horizontal with equal columns: the user on the start half, input on the end.
    prompt._chromeosAlignment = {x_align: prompt.x_align, y_align: prompt.y_align, y_expand: prompt.y_expand,
        orientation: prompt.orientation};
    prompt._chromeosHomogeneous = prompt.layout_manager.homogeneous;
    prompt._chromeosWells = [prompt._userWell, prompt._inputWell, prompt._mainBox].map(actor =>
        [actor, {x_align: actor.x_align, y_align: actor.y_align, x_expand: actor.x_expand}]);
    prompt.set({x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL, y_expand: true,
        orientation: Clutter.Orientation.HORIZONTAL});
    prompt.layout_manager.homogeneous = true;
    for (const well of [prompt._userWell, prompt._inputWell])
        well.y_align = Clutter.ActorAlign.CENTER;
    // The entry keeps its small CSS width instead of stretching across the half.
    prompt._mainBox.set({x_expand: false, x_align: Clutter.ActorAlign.CENTER});
    prompt.add_style_class_name('chromeos-bouncer');
    prompt.add_style_class_name('andromeda-bouncer');
    if (card)
        prompt.add_style_class_name('chromeos-bouncer-card');
    if (card && blur)
        addWallpaperBlur(prompt, {brightness: 1 - BOUNCER_DIM});
    const title = stable(new St.Label({
        style_class: 'chromeos-bouncer-title',
        text: ENTER_PASSWORD,
        x_align: Clutter.ActorAlign.CENTER,
    }));
    prompt._chromeosTitle = title;
    prompt._chromeosHints = new Map([prompt._textEntry, prompt._passwordEntry].map(entry => [entry, entry.hint_text]));
    prompt._chromeosAvatarSize = prompt._userWell.child?._avatar?._iconSize ?? 64;
    prompt._chromeosCancel = {opacity: prompt.cancelButton.opacity,
        reactive: prompt.cancelButton.reactive, can_focus: prompt.cancelButton.can_focus};
    prompt._chromeosMessageIndex = prompt._inputWell.get_children().indexOf(prompt._message);
    prompt._inputWell.insert_child_at_index(title, 0);
    prompt._inputWell.set_child_above_sibling(prompt._message, prompt._mainBox);
    prompt._chromeosBalance = stable(new BouncerBalance(prompt));
    prompt._inputWell.insert_child_at_index(prompt._chromeosBalance, 0);
    prompt._message.add_style_class_name('chromeos-bouncer-message');
    prompt._entry.hint_text = '';
    prompt._chromeosShapes = new PasswordShapes(prompt);
    dressSubmit(prompt, palette);
    hideCancelButton(prompt);
    if (fingerprint) {
        prompt._chromeosFingerprint = new BouncerFingerprint(prompt, palette);
        prompt._chromeosFingerprint.enable();
    }
}

// Keep stock's next in its well, transparent and unfocusable. Its spinner still
// paints there; the footer mirrors the existing empty-entry/verifier policy.
function dressSubmit(prompt, palette) {
    const next = prompt._nextButton;
    const well = prompt._defaultButtonWell;
    const eye = prompt._passwordEntry.get_secondary_icon();
    prompt._chromeosSubmit = {eyeActor: eye, next: {style: next.style, can_focus: next.can_focus, visible: next.visible,
        icon_name: next.icon_name, opacity: next.opacity}, well: {x_expand: well.x_expand, x_align: well.x_align},
        eye: eye && {can_focus: eye.can_focus, reactive: eye.reactive, accessible_name: eye.accessible_name, opacity: eye.opacity}};
    next.show();
    next.opacity = 0;
    next.can_focus = false;
    well.add_style_class_name('andromeda-bouncer-well');
    // BinLayout only honors END on an expanding child (stock sets both).
    well.set({x_expand: true, x_align: Clutter.ActorAlign.END});
    // St's :rtl pseudo class didn't follow direction changes here; mirror with a class.
    const mirrored = () => [prompt._passwordEntry, prompt._textEntry, well];
    const direction = () => {
        const rtl = prompt.get_text_direction() === Clutter.TextDirection.RTL;
        for (const actor of mirrored()) {
            if (rtl)
                actor.add_style_class_name('andromeda-bouncer-rtl');
            else
                actor.remove_style_class_name('andromeda-bouncer-rtl');
        }
    };
    prompt.connectObject('notify::text-direction', direction, prompt);
    direction();
    if (eye) {
        eye.set({can_focus: true, accessible_name: 'Show password'});
        eye.add_style_class_name('andromeda-bouncer-reveal');
        eye.connectObject('key-focus-in', () => eye.add_style_pseudo_class('focus'),
            'key-focus-out', () => eye.remove_style_pseudo_class('focus'), prompt);
        const gesture = eye.get_actions().find(action => action.name === 'entry-icon-click-gesture');
        gesture?.connectObject('should-handle-sequence', () => {
            if (eye.reactive)
                prompt._passwordEntry.grab_key_focus();
            return true;
        }, prompt);
        prompt._chromeosRevealGesture = gesture;
        const keys = new Clutter.KeyController();
        keys.connectObject('key-press', () => {
            const [, key] = keys.get_key();
            if (![Clutter.KEY_space, Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key) || !eye.reactive)
                return Clutter.EVENT_PROPAGATE;
            // Updating password-char/input hints needs input-method focus, and the
            // entry relayouts after this event: leave focus in the entry, as a click does.
            prompt._passwordEntry.grab_key_focus();
            prompt._passwordEntry.emit('secondary-icon-clicked');
            return Clutter.EVENT_STOP;
        }, prompt);
        eye.add_action(keys);
        prompt._chromeosRevealKeys = keys;
    }
    prompt._chromeosSubmitSensitive = next.reactive;
    const sync = () => {
        if (!prompt._chromeosSubmit || !prompt._chromeosSignIn || prompt._chromeosSyncingNext || !prompt._entry)
            return;
        prompt._chromeosSyncingNext = true;
        const sensitive = prompt._entry.reactive && prompt._entry.text.length > 0 &&
            prompt._defaultButtonWellActor === next;
        next.reactive = sensitive;
        next.can_focus = false;
        next.remove_transition('opacity');
        next.opacity = 0;
        const signIn = prompt._chromeosSignIn;
        if (signIn && !prompt._chromeosDeferSubmitStyle) {
            const actionPalette = prompt._chromeosActionPalette ?? palette;
            signIn.label = prompt._entry === prompt._passwordEntry ? 'Sign in' : 'Next';
            signIn.reactive = signIn.can_focus = sensitive;
            const text = prompt._chromeosInk?.text ?? actionPalette.onSurface;
            const style = sensitive
                ? `background-color: ${actionPalette.signIn}; color: ${actionPalette.onSignIn};`
                : `background-color: ${greeterTint(text, 0.12)}; color: ${greeterTint(text, 0.38)};`;
            if (signIn.style !== style)
                signIn.style = style;
        }
        if (eye && !prompt._chromeosPasswordGone) {
            eye.opacity = prompt._defaultButtonWellActor === prompt._spinner ? 0 : 255;
            eye.reactive = prompt._passwordEntry.reactive && eye.opacity > 0;
            eye.accessible_name = prompt._passwordEntry.password_visible ? 'Hide password' : 'Show password';
        }
        prompt._chromeosSyncingNext = false;
    };
    // Preserve stock sensitivity separately from the empty-entry policy. A retained
    // bound wrapper falls through after undressing, just like InjectionManager patches.
    prompt._chromeosSubmitMethods = [];
    for (const name of ['updateSensitivity', 'updateEntry', 'setActorInDefaultButtonWell', 'setUser', 'setQuestion']) {
        const original = prompt[name];
        const descriptor = Object.getOwnPropertyDescriptor(prompt, name);
        prompt._chromeosSubmitMethods.push([name, descriptor]);
        // stock: gdm/authPrompt.js AuthPrompt
        prompt[name] = function (...args) {
            if (!this._chromeosSubmit || !this._chromeosSignIn)
                return original.apply(this, args);
            // Lock resets often set the very same user. Rebuilding its 190px avatar
            // and name while the curtain starts moving needlessly invalidates layout.
            if (name === 'setUser' && this._userWell.child?._user === args[0])
                return undefined;
            const entry = this._entry;
            const transferSensitivity = name === 'updateEntry' && this._queryingService && entry.reactive;
            this._chromeosSyncingNext = true;
            next.reactive = this._chromeosSubmitSensitive;
            let result;
            try {
                // Swap the well atomically so the eye never overlaps a fading spinner.
                if (name === 'setActorInDefaultButtonWell')
                    args[1] = false;
                result = original.apply(this, args);
                if (name === 'setQuestion')
                    this._chromeosHints.set(this._entry, args[0]);
                this._chromeosSubmitSensitive = next.reactive;
            } finally {
                this._chromeosSyncingNext = false;
                sync();
            }
            // Shell 51.2 enables and focuses the entry before swapping it.
            if (transferSensitivity && this._entry !== entry)
                this.updateSensitivity({sensitive: true});
            return result;
        };
    }
    next.connectObject('notify::reactive', () => {
        if (!prompt._chromeosSyncingNext) {
            prompt._chromeosSubmitSensitive = next.reactive;
            sync();
        }
    }, prompt);
    for (const entry of [prompt._textEntry, prompt._passwordEntry])
        entry.connectObject('notify::text', sync, 'notify::reactive', sync, prompt);
    prompt._passwordEntry.connectObject('notify::password-visible', sync,
        'destroy', () => (prompt._chromeosPasswordGone = true), prompt);
    prompt._chromeosSyncSubmit = sync;
    sync();
}

export function undressBouncerPrompt(prompt) {
    if (!prompt._chromeosTitle)
        return;
    prompt._chromeosFingerprint?.disable();
    const {next, well, eye} = prompt._chromeosSubmit;
    prompt._chromeosSignIn?.disconnectObject(prompt);
    prompt._chromeosSignIn = null;
    for (const actor of [prompt, prompt._nextButton, prompt._textEntry, prompt._passwordEntry])
        actor?.disconnectObject(prompt);
    const reveal = prompt._chromeosSubmit.eyeActor;
    if (reveal && eye) {
        reveal.disconnectObject(prompt);
        prompt._chromeosRevealGesture?.disconnectObject(prompt);
        prompt._chromeosRevealKeys.disconnectObject(prompt);
        reveal.remove_action(prompt._chromeosRevealKeys);
        reveal.remove_style_class_name('andromeda-bouncer-reveal');
        reveal.remove_style_pseudo_class('focus');
        reveal.set(eye);
    }
    for (const [name, descriptor] of prompt._chromeosSubmitMethods) {
        if (descriptor)
            Object.defineProperty(prompt, name, descriptor);
        else
            delete prompt[name];
    }
    prompt._defaultButtonWell.remove_style_class_name('andromeda-bouncer-well');
    prompt._nextButton.set({...next, reactive: prompt._chromeosSubmitSensitive});
    prompt._defaultButtonWell.set(well);
    prompt.remove_style_class_name('chromeos-bouncer');
    for (const actor of [prompt._passwordEntry, prompt._textEntry, prompt._defaultButtonWell])
        actor.remove_style_class_name('andromeda-bouncer-rtl');
    for (const entry of [prompt._textEntry, prompt._passwordEntry])
        entry.remove_style_class_name('andromeda-bouncer-sheet-field');
    prompt.remove_style_class_name('andromeda-bouncer');
    prompt.remove_style_class_name('chromeos-bouncer-card');
    removeWallpaperBlur(prompt);
    prompt.set(prompt._chromeosAlignment);
    prompt.layout_manager.homogeneous = prompt._chromeosHomogeneous;
    for (const [actor, props] of prompt._chromeosWells)
        actor.set(props);
    // The stock wells are often hidden while the dialog is torn down (unlock).
    destroyFromStockParent(prompt._chromeosBalance);
    destroyFromStockParent(prompt._chromeosTitle);
    if (prompt._chromeosShapes instanceof Clutter.Actor)
        destroyFromStockParent(prompt._chromeosShapes);
    else
        prompt._chromeosShapes?.destroy();
    prompt._message.remove_style_class_name('chromeos-bouncer-message');
    prompt._inputWell.set_child_at_index(prompt._message, prompt._chromeosMessageIndex);
    for (const [entry, hint] of prompt._chromeosHints)
        entry.hint_text = hint;
    const avatar = prompt._userWell.child?._avatar;
    if (avatar) {
        const restore = holdStable(avatar);
        avatar._iconSize = prompt._chromeosAvatarSize;
        avatar.update();
        restore();
    }
    prompt.cancelButton.set(prompt._chromeosCancel);
    prompt._chromeosAccessible.reverse().forEach(restore => restore());
    for (const field of Object.keys(prompt).filter(key => key.startsWith('_chromeos')))
        delete prompt[field];
    prompt._updateCancelButton();
}

export function bouncerActions(onBack, palette) {
    const styleClass = `andromeda-bouncer-action${palette.light ? ' andromeda-bouncer-action-light' : ''}`;
    const back = stable(new St.Button({label: 'Back', can_focus: true,
        style_class: styleClass,
        style: `background-color: ${palette.secondaryContainer}; color: ${palette.onSecondaryContainer};`}));
    back.connect('clicked', onBack);
    const signIn = stable(new St.Button({label: 'Sign in', can_focus: false, reactive: false,
        style_class: styleClass}));
    return {back, signIn};
}

export function syncBouncerActions(prompt, back, signIn, palette) {
    prompt._chromeosActionPalette = palette;
    const light = 'andromeda-bouncer-action-light';
    for (const actor of [back, signIn]) {
        if (actor.has_style_class_name(light) !== palette.light)
            actor[palette.light ? 'add_style_class_name' : 'remove_style_class_name'](light);
    }
    const style = `background-color: ${palette.secondaryContainer}; color: ${palette.onSecondaryContainer};`;
    if (back.style !== style)
        back.style = style;
    prompt._chromeosSyncSubmit();
}

export function bindBouncerActions(prompt, signIn) {
    prompt._chromeosSignIn = signIn;
    signIn.connectObject('destroy', () => {
        if (prompt._chromeosSignIn === signIn)
            prompt._chromeosSignIn = null;
    }, prompt);
    prompt._chromeosSyncSubmit();
}

// Monitor geometry is in logical pixels. Never infer card mode from a partially
// allocated actor, including while a scale/monitor change is being processed.
export function bouncerCardGeometry(monitor) {
    if (!monitor || monitor.width < 1600 || monitor.height < 900)
        return null;
    return {width: Math.max(1280, Math.min(1440, monitor.width * 0.72)),
        height: Math.max(720, Math.min(810, monitor.height * 0.72))};
}

export function bouncerCardStyle(palette, blur = true) {
    return `background-color: ${greeterTint(palette.card, blur ? palette.light ? 0.86 : 0.72 : 1)};`;
}

export function createBouncerCard(palette, blur = true) {
    return stable(new St.Widget({visible: false, style_class: 'andromeda-bouncer-card',
        style: bouncerCardStyle(palette, blur)}));
}

function sheetInk(palette) {
    const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
    const luminance = ([red, green, blue]) =>
        0.2126 * linearized(red) + 0.7152 * linearized(green) + 0.0722 * linearized(blue);
    // Round down to account for 8-bit compositing over black wallpaper.
    const alpha = Math.floor(LIGHT_SHEET_ALPHA * 255) / 255;
    const fill = rgb(palette.card).map(channel => Math.floor(channel * alpha));
    const maximum = (luminance(fill) + 5) / 4.5 - 5;
    const darken = color => {
        const ink = rgb(color);
        if (luminance(ink) <= maximum)
            return color;
        // Keep each role's hue and find the lightest shade that passes on the sheet.
        const shade = level => ink.map(channel => Math.floor(channel * level / 255));
        let low = 0, high = 255;
        while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (luminance(shade(mid)) <= maximum)
                low = mid;
            else
                high = mid;
        }
        return `#${shade(low).map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
    };
    return {text: darken(palette.onCard), variant: darken(palette.onCardVariant), error: darken(palette.cardError)};
}

export function bouncerInk(card, palette) {
    const sheet = palette.light && !card?._geometry;
    const ink = card?._geometry
        ? {text: palette.onCard, variant: palette.onCardVariant, error: palette.cardError}
        : sheet ? sheetInk(palette)
            : {text: palette.onSurface, variant: palette.onSurfaceVariant, error: palette.error};
    // Another layer of card tint keeps the field lighter than the sheet over black wallpaper.
    const fieldFill = greeterTint(sheet ? palette.card : ink.text);
    const fieldStyle = `color: ${ink.text}; background-color: ${fieldFill};` +
        (sheet ? ` border: 1px solid ${ink.text};` : '');
    return {...ink, sheet, fieldStyle};
}

export function syncBouncerFieldInk(prompt, ink, stageOnly = false) {
    for (const entry of [prompt._textEntry, prompt._passwordEntry]) {
        if (stageOnly && !entry.get_stage())
            continue;
        const sheet = 'andromeda-bouncer-sheet-field';
        if (entry.has_style_class_name(sheet) !== ink.sheet)
            entry[ink.sheet ? 'add_style_class_name' : 'remove_style_class_name'](sheet);
        if (entry.style !== ink.fieldStyle)
            entry.style = ink.fieldStyle;
    }
}

export function syncBouncerMessageInk(prompt, ink = prompt._chromeosInk) {
    const message = prompt._message;
    const {error, variant} = ink;
    const style = `color: ${message.has_style_class_name('login-dialog-message-warning') ? error : variant};`;
    if (message.style !== style)
        message.style = style;
}

export function syncBouncerCard(card, monitor, powerSaving = false) {
    card._geometry = bouncerCardGeometry(monitor);
    if (card._geometry) {
        addSoftShadow(card, {radius: 28, cutout: true});
        // Attach while hidden: the shared cache prepares samples before the first reveal.
        addWallpaperBlur(card).opacity = powerSaving ? 0 : 1;
    } else {
        removeSoftShadow(card);
        removeWallpaperBlur(card);
    }
}

export function allocateBouncer(prompt, back, width, height, s, place, signIn = null, card = null) {
    const geometry = card?._geometry;
    const cardWidth = geometry?.width ?? width;
    const cardHeight = geometry?.height ?? height;
    const cardX = (width - cardWidth) / 2, cardY = (height - cardHeight) / 2;
    if (card?.visible)
        place(card, cardX, cardY, cardWidth, cardHeight);
    const contentWidth = Math.min(922 * s, cardWidth - 64 * s);
    const contentHeight = Math.min(576 * s, cardHeight - (geometry ? 144 : 192) * s);
    if (prompt.visible)
        place(prompt, (width - contentWidth) / 2, (height - contentHeight) / 2, contentWidth, contentHeight);
    const footerWidth = geometry ? cardWidth - 48 * s : Math.min(contentWidth, width - 224 * s);
    const rtl = prompt.get_text_direction() === Clutter.TextDirection.RTL;
    for (const [actor, end] of [[back, rtl], [signIn, !rtl]]) {
        if (!actor?.visible)
            continue;
        const [, w] = actor.get_preferred_width(52 * s);
        place(actor, (width - footerWidth) / 2 + (end ? footerWidth - w : 0),
            cardY + cardHeight - (geometry ? 76 : 100) * s, w, 52 * s);
    }
}

class NameLayout extends Clutter.LayoutManager {
    static {
        GObject.registerClass(this);
    }

    vfunc_get_preferred_width() {
        const width = 248 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [width, width];
    }

    vfunc_get_preferred_height() {
        const height = 60 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return [height, height];
    }

    vfunc_allocate(container, box) {
        const [label, chevron] = container.get_children();
        const [w, h] = box.get_size();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Match UserWidgetLabel's choice before allocating it; its previous label
        // may belong to a wider allocation. Keep the text itself centered, too.
        const availableWidth = Math.max(0, w - 80 * s);
        const shown = label.clutter_text ? label
            : label._realNameLabel.get_preferred_width(-1)[1] <= availableWidth
                ? label._realNameLabel : label._userNameLabel;
        const labelWidth = Math.min(availableWidth, shown.get_preferred_width(-1)[1]);
        const [, natHeight] = shown.get_preferred_height(labelWidth);
        const labelHeight = Math.min(h, natHeight);
        const labelX = Math.round((w - labelWidth) / 2);
        const y = Math.round((h - labelHeight) / 2);
        const childBox = new Clutter.ActorBox({x1: labelX, y1: y, x2: labelX + labelWidth, y2: y + labelHeight});
        label.allocate(childBox);
        const x = container.get_text_direction() === Clutter.TextDirection.RTL ? 16 * s : w - 36 * s;
        childBox.set_origin(x, (h - 20 * s) / 2);
        childBox.set_size(20 * s, 20 * s);
        chevron.allocate(childBox);
    }
}

function nameTexts(label) {
    return (label.clutter_text ? [label] : [label._realNameLabel, label._userNameLabel])
        .filter(Boolean).map(text => text.clutter_text);
}

class BouncerNameLabel extends St.Label {
    static {
        GObject.registerClass(this);
    }

    vfunc_get_preferred_width(forHeight) {
        // The column determines the label's width, even for long names.
        const [minimum] = super.vfunc_get_preferred_width(forHeight);
        return [minimum, minimum];
    }
}

export function dressBouncerUser(widget, onSwitch, palette, {switchable = true, name = null, plainLabel = false} = {}) {
    const label = widget._label;
    const saved = {text: widget._user ? null : label.text, opacity: label.opacity,
        label: {x_align: label.x_align, y_align: label.y_align},
        // A real user's stock label is a UserWidgetLabel holding two St.Labels.
        texts: nameTexts(label).map(text => [text, {line_alignment: text.line_alignment,
            y_align: text.y_align, ellipsize: text.ellipsize}]),
        restoreAccessible: [widget, widget._avatar].map(holdStable)};
    if (plainLabel) {
        widget.add_style_class_name('andromeda-login-plain-name');
        const user = widget._user;
        if (!user) {
            widget.add_style_class_name('andromeda-login-typed-name');
            label.set({text: name || 'Other user', opacity: 0});
            return {...saved, plainLabel, labelActor: label, labelStyle: label.style};
        }
        const nameLabel = stable(new BouncerNameLabel({style_class: 'user-widget-label',
            x_align: Clutter.ActorAlign.FILL, x_expand: true}));
        nameLabel.clutter_text.set({single_line_mode: true, line_wrap: false, ellipsize: Pango.EllipsizeMode.END});
        const syncName = () => {
            nameLabel.text = user.is_loaded ? user.get_real_name() || user.get_user_name() : '';
        };
        syncName();
        user.connectObject('changed', syncName, 'notify::is-loaded', syncName, nameLabel);
        const stockLabel = {visible: label.visible, labelActor: widget.label_actor};
        const well = widget.get_parent();
        const widgetAlignment = {x_align: widget.x_align, x_expand: widget.x_expand};
        const wellAlignment = {x_align: well.x_align, x_expand: well.x_expand};
        const fillColumn = {x_align: Clutter.ActorAlign.FILL, x_expand: true};
        well.set(fillColumn);
        widget.set(fillColumn);
        // AuthPrompt reuses the well when it replaces this widget.
        widget.connectObject('destroy', () => well.set(wellAlignment), well);
        saved.restoreAccessible.push(holdStable(label));
        label.hide();
        widget.insert_child_at_index(nameLabel, widget.get_children().indexOf(label));
        widget.label_actor = nameLabel;
        return {...saved, plainLabel, labelActor: nameLabel, stockLabel, widgetAlignment, well, wellAlignment};
    }
    widget.remove_child(label);
    const box = stable(new St.Widget({style_class: 'andromeda-login-name-box', layout_manager: new NameLayout()}));
    label.set({x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER});
    for (const text of nameTexts(label)) {
        text.set({y_align: Clutter.ActorAlign.CENTER, line_alignment: Pango.Alignment.CENTER,
            ellipsize: Pango.EllipsizeMode.END});
    }
    box.add_child(label);
    box.add_child(new St.Icon({icon_name: 'pan-down-symbolic', icon_size: 20,
        visible: switchable,
        y_align: Clutter.ActorAlign.CENTER}));
    const button = stable(new St.Button({child: box, can_focus: switchable, reactive: switchable,
        style_class: 'andromeda-bouncer-name',
        style: `background-color: ${switchable ? palette.dropdown : palette.pill}; color: ${palette.onPill};`}));
    if (palette.light)
        button.add_style_class_name('andromeda-bouncer-name-light');
    if (!switchable) {
        button.add_style_class_name('andromeda-bouncer-name-plain');
        box.layout_manager = new Clutter.BinLayout();
    }
    const binding = widget._user
        ? widget.bind_property('label-actor', button, 'label-actor', GObject.BindingFlags.SYNC_CREATE) : null;
    if (!widget._user) {
        button.label_actor = label;
        label.set({text: name ?? 'Other user', opacity: 255});
    }
    button.connect('clicked', onSwitch);
    widget.add_child(button);
    return {...saved, button, box, binding, nameStyle: button.style, switchable};
}

export function syncBouncerUser(saved, switchable, palette, ink = null) {
    if (saved.plainLabel) {
        const style = `color: ${ink};`;
        if (saved.labelActor.style !== style)
            saved.labelActor.style = style;
        return;
    }
    if (saved.switchable === switchable)
        return;
    saved.switchable = switchable;
    saved.button.set({reactive: switchable, can_focus: switchable});
    saved.box.get_last_child().visible = switchable;
    saved.box.layout_manager = switchable ? new NameLayout() : new Clutter.BinLayout();
    saved.button[switchable ? 'remove_style_class_name' : 'add_style_class_name']('andromeda-bouncer-name-plain');
    saved.nameStyle = `background-color: ${switchable ? palette.dropdown : palette.pill}; color: ${palette.onPill};`;
    if (saved.button.style !== saved.nameStyle)
        saved.button.style = saved.nameStyle;
}

export function undressBouncerUser(widget, saved) {
    if (saved.plainLabel) {
        widget.remove_style_class_name('andromeda-login-plain-name');
        if (saved.stockLabel) {
            widget._user.disconnectObject(saved.labelActor);
            widget._label.visible = saved.stockLabel.visible;
            widget.label_actor = saved.stockLabel.labelActor;
            widget.disconnectObject(saved.well);
            saved.well.set(saved.wellAlignment);
            widget.set(saved.widgetAlignment);
            saved.labelActor.destroy();
        } else {
            widget.remove_style_class_name('andromeda-login-typed-name');
            saved.labelActor.style = saved.labelStyle;
        }
    } else {
        saved.binding?.unbind();
        saved.box.remove_child(widget._label);
        saved.button.destroy();
        widget.add_child(widget._label);
    }
    if (!widget._user)
        widget._label.text = saved.text;
    widget._label.opacity = saved.opacity;
    widget._label.set(saved.label);
    for (const [text, props] of saved.texts)
        text.set(props);
    saved.restoreAccessible.reverse().forEach(restore => restore());
}

export function bouncerControls(prompt, back, name, extras = []) {
    const entry = prompt?._entry;
    return [entry, entry && entry === prompt?._passwordEntry ? entry.get_secondary_icon() : null,
        name, back, prompt?._chromeosSignIn, ...extras].filter(Boolean);
}

function focusable(actor) {
    if (!actor.reactive || !actor.can_focus || !actor.mapped)
        return false;
    for (let parent = actor; parent; parent = parent.get_parent()) {
        if (!parent.visible || parent.opacity === 0)
            return false;
    }
    return true;
}

// Observe combinations before Shell consumes them; Alt on the curtain still
// reaches stock. Tab uses the same explicit order as an Alt tap on the bouncer.
export class BouncerFocus {
    constructor(dialog, controls) {
        this._dialog = dialog;
        this._controls = controls;
        this._held = new Set();
    }

    enable() {
        this._filter = Clutter.Event.add_filter(null, event => this._event(event));
    }

    _event(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE ||
            type === Clutter.EventType.TOUCH_BEGIN)
            this._alt = null;
        // With an input method focused (the password entry) every key arrives twice: the
        // original, then the IM's re-injected copy. Judge taps on the originals only.
        if ((type !== Clutter.EventType.KEY_PRESS && type !== Clutter.EventType.KEY_RELEASE) ||
            event.get_flags() & Clutter.EventFlags.FLAG_INPUT_METHOD)
            return Clutter.EVENT_PROPAGATE;
        const key = event.get_key_symbol();
        const controls = this._controls().filter(focusable);
        const focus = global.stage.key_focus;
        const active = this._dialog.mapped && focus && this._dialog.contains(focus) && controls.length > 0;
        if (type === Clutter.EventType.KEY_PRESS) {
            const modifiers = Clutter.ModifierType.SHIFT_MASK | Clutter.ModifierType.CONTROL_MASK |
                Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.META_MASK |
                Clutter.ModifierType.HYPER_MASK | Clutter.ModifierType.MOD5_MASK |
                Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK |
                Clutter.ModifierType.BUTTON3_MASK | Clutter.ModifierType.BUTTON4_MASK |
                Clutter.ModifierType.BUTTON5_MASK;
            this._alt = active && this._held.size === 0 && !(event.get_state() & modifiers) &&
                [Clutter.KEY_Alt_L, Clutter.KEY_Alt_R].includes(key) ? {key, first: controls[0]} : null;
            this._held.add(key);
            const tabModifiers = Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
                Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.META_MASK |
                Clutter.ModifierType.HYPER_MASK | Clutter.ModifierType.MOD5_MASK;
            if (active && [Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(key) &&
                !(event.get_state() & tabModifiers)) {
                let index = controls.indexOf(focus);
                if (index < 0)
                    index = controls.findIndex(actor => actor.contains(focus));
                const backwards = key === Clutter.KEY_ISO_Left_Tab || event.get_state() & Clutter.ModifierType.SHIFT_MASK;
                controls[(index + (backwards ? -1 : 1) + controls.length) % controls.length].grab_key_focus();
                return Clutter.EVENT_STOP;
            }
        } else {
            this._held.delete(key);
            const tap = this._alt;
            this._alt = null;
            if (active && tap?.key === key && tap.first === controls[0]) {
                // Exact match first: the reveal icon lives inside the password entry.
                let index = controls.indexOf(focus);
                if (index < 0)
                    index = controls.findIndex(actor => actor.contains(focus));
                controls[(index + 1) % controls.length].grab_key_focus();
                // Let the release through: an input method that saw the press must see it.
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }

    destroy() {
        Clutter.Event.remove_filter(this._filter);
        this._filter = 0;
        this._alt = null;
        this._held.clear();
    }
}

export function bouncerAvatarFallback(avatar, palette, bouncer = false) {
    if (!avatar.child)
        return;
    const restore = holdStable(avatar);
    if (!avatar._user) {
        // Avatar.style changes call stock update() again through vfunc_style_changed.
        avatar.child = stable(new St.Bin({style_class: 'andromeda-avatar-initial',
            style: `background-color: ${palette.dropdown}; color: ${palette.onPill};`,
            child: new St.Icon({icon_name: 'avatar-default-symbolic', icon_size: 96,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})}));
        restore();
        return;
    }
    const name = avatar._user?.get_real_name() || avatar._user?.get_user_name() || '?';
    const fill = bouncer ? palette.card : palette.surfaceContainerHigh;
    const ink = bouncer ? palette.onCard : palette.onSurface;
    avatar.child = stable(new St.Label({text: Array.from(name.trim())[0]?.toLocaleUpperCase() || '?',
        style_class: 'andromeda-avatar-initial', x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER,
        style: `background-color: ${fill}; color: ${ink};`}));
    avatar.child.clutter_text.y_align = Clutter.ActorAlign.CENTER;
    restore();
}
