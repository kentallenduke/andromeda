import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {stableTree} from '../lib/a11y.js';
import {formatNumber} from '../lib/drawerCalculator.js';

function label(text, role) {
    const actor = new St.Label({text, style_class: `andromeda-drawer-dictionary-${role}`});
    actor.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
        ellipsize: Pango.EllipsizeMode.NONE});
    return actor;
}

// FlowLayout shares its line cache between width and height requests. A width
// request after measuring a horizontal flow can leave zero-height rows.
const UnitChips = GObject.registerClass(
class UnitChips extends St.Widget {
    vfunc_get_preferred_width() {
        const gap = Math.round(this.get_theme_node().get_length('spacing'));
        let minimum = 0, natural = 0;
        for (const chip of this.get_children()) {
            const [min, width] = chip.get_preferred_width(-1);
            minimum = Math.max(minimum, min);
            natural += (natural ? gap : 0) + Math.ceil(width);
        }
        return [minimum, natural];
    }

    vfunc_get_preferred_height(width) {
        const height = this._layout(width, false);
        return [height, height];
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._layout(Math.round(box.get_width()), true);
    }

    _layout(width, allocate) {
        const gap = Math.round(this.get_theme_node().get_length('spacing'));
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        let x = 0, y = 0, rowHeight = 0;
        for (const chip of this.get_children()) {
            const natural = Math.ceil(chip.get_preferred_width(-1)[1]);
            const w = width < 0 ? natural : Math.min(natural, width);
            const h = Math.ceil(chip.get_preferred_height(w)[1]);
            if (width >= 0 && x + w > width) {
                x = 0;
                y += rowHeight;
                rowHeight = 0;
            }
            if (allocate) {
                const left = rtl ? width - x - w : x;
                chip.allocate(new Clutter.ActorBox({x1: left, y1: y, x2: left + w, y2: y + h}));
            }
            rowHeight = Math.max(rowHeight, h);
            x += w + gap;
        }
        return y + rowHeight;
    }
});

export const DrawerCalculatorCard = GObject.registerClass(
class DrawerCalculatorCard extends St.Button {
    _init(answer, wireButton, canCopy) {
        const units = answer.kind === 'units';
        const expression = units ? `${formatNumber(answer.amount)} ${answer.from.symbol}` : answer.expression;
        super._init({
            style_class: 'andromeda-drawer-result andromeda-drawer-dictionary andromeda-drawer-calculator',
            reactive: true, can_focus: true, track_hover: true, x_expand: true,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            accessible_name: `${expression} = ${answer.text}`,
        });

        const content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const header = new St.BoxLayout({style_class: 'andromeda-drawer-result-content'});
        header.add_child(new St.Bin({
            style_class: 'andromeda-drawer-result-icon andromeda-drawer-symbolic-icon',
            y_align: Clutter.ActorAlign.CENTER, clip_to_allocation: true,
            child: new St.Icon({icon_name: 'accessories-calculator-symbolic', icon_size: 24}),
        }));
        const title = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
            y_align: Clutter.ActorAlign.CENTER});
        title.add_child(label(answer.text, 'word'));
        title.add_child(label(`${expression} =`, 'ipa'));
        header.add_child(title);

        const copyContent = new St.BoxLayout({style_class: 'andromeda-drawer-dictionary-copy-content'});
        copyContent.add_child(new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER}));
        const copyLabel = new St.Label({text: 'Copy', y_align: Clutter.ActorAlign.CENTER});
        copyContent.add_child(copyLabel);
        const copyButton = new St.Button({
            style_class: 'andromeda-drawer-dictionary-copy', child: copyContent,
            reactive: true, can_focus: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Copy result',
        });
        header.add_child(copyButton);
        content.add_child(header);

        const copy = text => {
            if (!canCopy())
                return;
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text.replaceAll(',', ''));
            copyLabel.text = 'Copied';
            this._cancelCopyTimeout();
            this._copyTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this._copyTimeoutId = 0;
                copyLabel.text = 'Copy';
                return GLib.SOURCE_REMOVE;
            });
        };
        this._copyTimeoutId = 0;
        this.connect('destroy', () => this._cancelCopyTimeout());
        this._drawerButtons = [this, copyButton];
        for (const button of this._drawerButtons)
            wireButton(button, () => copy(answer.text));
        if (units) {
            const chips = new UnitChips({style_class: 'andromeda-drawer-calculator-chips', x_expand: true,
                request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH});
            for (const text of answer.others) {
                const chip = new St.Button({style_class: 'andromeda-drawer-calculator-chip', label: text,
                    reactive: true, can_focus: true, track_hover: true, accessible_name: `Copy ${text}`});
                chips.add_child(chip);
                this._drawerButtons.push(chip);
                wireButton(chip, () => copy(text));
            }
            content.add_child(chips);
        }
        content.add_child(label(units ? 'Also: tap one to copy it' : 'Calculated on this computer', 'footer'));
        this.set_child(stableTree(content));
    }

    vfunc_get_preferred_height(width) {
        // The viewport needs the full height, including wrapped expressions and extra chip rows.
        const node = this.get_theme_node();
        const [, contentHeight] = this.get_child().get_preferred_height(node.adjust_for_width(width));
        const [, height] = node.adjust_preferred_height(contentHeight, contentHeight);
        return [height, height];
    }

    _cancelCopyTimeout() {
        if (this._copyTimeoutId)
            GLib.source_remove(this._copyTimeoutId);
        this._copyTimeoutId = 0;
    }
});
