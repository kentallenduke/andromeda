import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {stableTree} from '../lib/a11y.js';
import {Dictionary, parseDictionaryQuery} from '../lib/dictionary.js';

const PART_NAMES = {n: 'noun', v: 'verb', a: 'adjective', r: 'adverb'};

export class DrawerDictionary {
    constructor(path) {
        this._dictionary = new Dictionary(path);
        this._cancellable = this._hit = null;
    }

    async search(query, settingsSearch, hasMatches, render) {
        const parsed = parseDictionaryQuery(query);
        if (!parsed || (!parsed.explicit && hasMatches()))
            return;
        this.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        try {
            // Only GNOME Settings can still add to the two sections that block a lone word.
            if (!parsed.explicit && settingsSearch) {
                await settingsSearch;
                if (cancellable.is_cancelled() || hasMatches())
                    return;
            }
            const definition = await this._dictionary.lookup(parsed.term, cancellable);
            if (this._cancellable !== cancellable || cancellable.is_cancelled())
                return;
            this._hit = definition && {query, explicit: parsed.explicit, definition};
            if (definition)
                render();
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
        }
    }

    resultFor(query, hasMatches) {
        const hit = this._hit;
        if (hit?.query === query && (hit.explicit || !hasMatches))
            return hit.definition;
        return null;
    }

    cancel() {
        this._cancellable?.cancel();
        this._cancellable = null;
    }

    trim() {
        this.cancel();
        this._hit = null;
        this._dictionary.trim();
    }

    destroy() {
        this.cancel();
        this._hit = null;
        this._dictionary.destroy();
    }
}

function label(text, role, wrap = false) {
    const actor = new St.Label({text, style_class: `andromeda-drawer-dictionary-${role}`});
    if (wrap) {
        actor.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE});
    }
    return actor;
}

function copyText({word, parts}) {
    return [word, ...parts.flatMap(({pos, senses}) => [PART_NAMES[pos],
        ...senses.map(({definition, example}, index) =>
            `${index + 1}. ${definition}${example ? ` ("${example}")` : ''}`),
    ])].join('\n');
}

export const DrawerDictionaryCard = GObject.registerClass(
class DrawerDictionaryCard extends St.Button {
    _init(definition, wireButton, canCopy) {
        const {word, ipa, parts} = definition;
        const first = parts[0];
        super._init({
            style_class: 'andromeda-drawer-result andromeda-drawer-dictionary',
            reactive: true, can_focus: true, track_hover: true, x_expand: true,
            request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            accessible_name: `Definition of ${word}: ${PART_NAMES[first.pos]}, ${first.senses[0].definition}`,
        });
        this._copyTimeoutId = 0;

        const content = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, x_align: Clutter.ActorAlign.FILL,
        });
        const header = new St.BoxLayout({style_class: 'andromeda-drawer-result-content'});
        header.add_child(new St.Bin({
            style_class: 'andromeda-drawer-result-icon andromeda-drawer-symbolic-icon',
            y_align: Clutter.ActorAlign.CENTER, clip_to_allocation: true,
            child: new St.Icon({icon_name: 'accessories-dictionary-symbolic', icon_size: 24}),
        }));
        const headword = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        headword.add_child(label(word, 'word', true));
        if (ipa)
            headword.add_child(label(`/${ipa}/`, 'ipa', true));
        header.add_child(headword);

        const copyContent = new St.BoxLayout({style_class: 'andromeda-drawer-dictionary-copy-content'});
        copyContent.add_child(new St.Icon({icon_name: 'edit-copy-symbolic', icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER}));
        const copyLabel = label('Copy', 'copy-label');
        copyLabel.y_align = Clutter.ActorAlign.CENTER;
        copyContent.add_child(copyLabel);
        const copyButton = new St.Button({
            style_class: 'andromeda-drawer-dictionary-copy',
            reactive: true, can_focus: true, track_hover: true, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: 'Copy definition', child: copyContent,
        });
        header.add_child(copyButton);
        content.add_child(header);

        for (const {pos, total, senses} of parts) {
            const part = new St.BoxLayout({
                style_class: 'andromeda-drawer-dictionary-part', orientation: Clutter.Orientation.VERTICAL,
            });
            part.add_child(label(PART_NAMES[pos], 'pos'));
            senses.forEach(({definition: text, example}, index) => {
                const sense = new St.BoxLayout({style_class: 'andromeda-drawer-dictionary-sense'});
                const number = label(String(index + 1), 'number');
                number.y_align = Clutter.ActorAlign.START;
                sense.add_child(number);
                const meaning = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
                meaning.add_child(label(text, 'definition', true));
                if (example)
                    meaning.add_child(label(`“${example}”`, 'example', true));
                sense.add_child(meaning);
                part.add_child(sense);
            });
            if (total > senses.length)
                part.add_child(label(`+ ${total - senses.length} more`, 'more'));
            content.add_child(part);
        }
        content.add_child(label('Open English WordNet · offline', 'footer', true));
        this.set_child(stableTree(content));

        const text = copyText(definition);
        const copy = () => {
            if (!canCopy())
                return;
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            copyLabel.text = 'Copied';
            this._cancelCopyTimeout();
            this._copyTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this._copyTimeoutId = 0;
                copyLabel.text = 'Copy';
                return GLib.SOURCE_REMOVE;
            });
        };
        this._drawerButtons = [this, copyButton];
        for (const button of this._drawerButtons)
            wireButton(button, copy);
        this.connect('destroy', () => this._cancelCopyTimeout());
    }

    vfunc_get_preferred_height(width) {
        // The scroll view uses minimum heights, but wrapped text needs its full height.
        const node = this.get_theme_node();
        const [, contentHeight] = this.get_child()?.get_preferred_height(node.adjust_for_width(width)) ?? [0, 0];
        const [, height] = node.adjust_preferred_height(contentHeight, contentHeight);
        return [height, height];
    }

    _cancelCopyTimeout() {
        if (this._copyTimeoutId)
            GLib.source_remove(this._copyTimeoutId);
        this._copyTimeoutId = 0;
    }
});
