import {addCompactButton} from '../lib/compactCircle.js';

const compact = 'chromeos-compact-button';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

class Signals {
    constructor() {
        this.signals = [];
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this.signals = this.signals.filter(signal => signal.owner !== owner);
    }

    emit(name) {
        for (const signal of this.signals) {
            if (signal.name === name)
                signal.callback();
        }
    }
}

function fixture(scale, highlight, classes = []) {
    const panel = Object.assign(new Signals(), {
        highlight,
        compact: false,
        has_style_class_name(name) { return name === 'andromeda-compact' && this.compact; },
        get_theme_node() {
            return {
                get_length: name => {
                    if (name === '-andromeda-highlight-inset')
                        return (this.compact ? 4 : 6) * scale;
                    assert(name === '-andromeda-highlight-height', 'use the panel highlight height');
                    return this.highlight * scale;
                },
                get_min_height: () => (this.compact ? 28 : 36) * scale,
            };
        },
    });
    const button = Object.assign(new Signals(), {
        classes: new Set(classes),
        add_style_class_name(name) { this.classes.add(name); },
        has_style_class_name(name) { return this.classes.has(name); },
        container: {
            style: 'padding: 0;',
            writes: 0,
            get_style() { return this.style; },
            set_style(style) {
                this.style = style;
                this.writes++;
                button.emit('style-changed');
            },
        },
    });
    const release = addCompactButton(button, panel, {scale_factor: scale});
    return {button, panel, release};
}

const floor = width => `padding: 0; min-width: ${width}px;`;
for (const scale of [1, 2]) {
    const {button, panel, release} = fixture(scale, 23.99);
    const {container} = button;
    assert(button.has_style_class_name(compact) && container.writes === 1 && container.style === floor(44),
        'text scale 1 reserves the 32px pill plus the borders');
    for (const [textScale, highlight, width] of [[1.25, 29.99, 52], [1.5, 35.99, 60], [2, 47.99, 76]]) {
        const writes = container.writes;
        panel.highlight = highlight;
        panel.emit('style-changed');
        button.emit('style-changed');
        assert(container.style === floor(width) && container.writes === writes + 1,
            `text scale ${textScale} at UI scale ${scale} reserves a pill and sets its width once`);
    }
    panel.highlight = 18;
    button.emit('style-changed');
    assert(container.style === floor(44), 'small text still fits the highlight in the 36px bar');
    panel.highlight = 0;
    button.emit('style-changed');
    assert(container.style === 'padding: 0;', 'a panel without a highlight height restores the original style');
    panel.highlight = 23.99;
    button.emit('style-changed');
    assert(container.style === floor(44), 'returning to default text restores the default pill');
    panel.compact = true;
    for (const [highlight, width] of [[19.994, 36], [24.99, 36], [29.99, 38]]) {
        panel.highlight = highlight;
        panel.emit('style-changed');
        assert(container.style === floor(width), 'compact reserves a 28px pill or the scaled height plus the borders');
    }
    panel.compact = false;
    panel.highlight = 29.99;
    button.emit('style-changed');
    button.classes.delete(compact);
    button.emit('notify::style-class');
    assert(container.style === 'padding: 0;', 'removing the compact class restores the original style');
    button.classes.add(compact);
    button.emit('notify::style-class');
    assert(container.style === floor(52), 'adding the compact class again restores the minimum width');
    release();
    panel.highlight = 36;
    panel.emit('style-changed');
    button.emit('style-changed');
    assert(container.style === 'padding: 0;' && !panel.signals.length && !button.signals.length,
        'disabling restores the original style and disconnects both sources');
}

for (const className of ['axb35-power-indicator', 'andromeda-focus-chip']) {
    const {button, panel} = fixture(1, 36, [className]);
    assert(button.has_style_class_name(compact) && button.container.writes === 0 &&
        !button.signals.length && !panel.signals.length, `${className} keeps its pill sizing`);
}

const {button, panel, release} = fixture(1, 36);
assert(button.container.style === floor(60), 'a button created with Large Text starts at the correct width');
button.emit('destroy');
assert(!panel.signals.length && !button.signals.length, 'destroying an owned button disconnects its watchers');
const writes = button.container.writes;
release();
assert(button.container.writes === writes, 'cleanup after destroy leaves the disposed container alone');

print('Compact pills: PASS (text and UI scales, pills, class removal, disable and destroy)');
