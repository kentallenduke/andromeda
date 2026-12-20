import Gtk from 'gi://Gtk?version=4.0';

const CSS = `
.answer-field {
    min-height: 38px;
    border-radius: 24px;
    padding: 4px 6px 4px 14px;
    background: var(--card-bg-color);
    border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
}
.answer-field:focus-within {
    border-color: var(--accent-bg-color);
}
.answer-entry, .answer-entry text {
    background: transparent;
    border: none;
    box-shadow: none;
    min-height: 0;
    padding: 0;
}
.answer-entry:focus-within {
    outline: none;
}
.answer-card {
    padding: 14px;
    border-radius: 20px;
    border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
    background: var(--card-bg-color);
}
.answer-button {
    min-height: 40px;
    border-radius: 20px;
    padding: 0 12px;
    font-size: 1em;
    font-weight: 600;
}
.answer-user-bubble {
    padding: 10px 14px;
    border-radius: 18px;
    background: color-mix(in srgb, currentColor 10%, transparent);
}
.local-answer-text, .local-answer-card-title, .local-answer-question label {
    font-size: 1.071429em;
    line-height: 1.466667;
}
.local-answer-card-title { font-weight: 600; }
.local-answer-caption { font-size: 0.928571em; line-height: 1.384615; }
.local-answer-thumb, .local-answer-code {
    border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
}
.local-answer-thumb { border-radius: 12px; }
.local-answer-code {
    border-radius: 14px;
    padding: 6px 12px 10px;
    background: color-mix(in srgb, currentColor 5%, transparent);
}
.local-answer-code-header, .local-answer-code-header button { font-size: 0.857143em; }
.local-answer-code-header button { font-size: inherit; padding: 2px 4px; min-height: 22px; }
.local-answer-code-text { font-size: 0.928571em; }
.local-answer-actions .answer-button, .local-answer-actions menubutton button {
    min-height: 36px;
    padding: 0 12px;
    border-radius: 18px;
    font-weight: 600;
}
.local-answer-badge {
    background: color-mix(in srgb, currentColor 10%, transparent);
    border-radius: 99px;
    min-width: 36px;
    min-height: 36px;
}
.local-answer-send { min-width: 38px; min-height: 38px; padding: 0; }
`;

export function installAnswerStyle(display) {
    const provider = new Gtk.CssProvider();
    provider.load_from_string(CSS);
    Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}
