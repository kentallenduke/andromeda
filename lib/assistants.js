export const ASSISTANTS = [
    {id: 'gemini', name: 'Gemini', webUrl: 'https://gemini.google.com/app',
        palette: ['#1A73E8', '#4C8DF6', '#7CB4FF', '#3367D6']},
    {id: 'chatgpt', name: 'ChatGPT', webUrl: 'https://chatgpt.com/',
        palette: ['#FFFFFF', '#E6E6E6', '#F7F7F7', '#CFCFCF']},
    {id: 'claude', name: 'Claude', webUrl: 'https://claude.ai/new',
        palette: ['#D97757', '#E8966F', '#C8613F', '#F0A67F']},
    {id: 'local', name: 'Local model', ask: 'your local model',
        palette: ['#2EBD85', '#58D6A1', '#8AE8BF', '#1F9D6B']},
];

export const WEB_ASSISTANTS = ASSISTANTS.filter(provider => provider.webUrl);

export function glintAssistant(settings) {
    const id = settings.get_string('magic-pointer-assistant');
    return ASSISTANTS.find(provider => provider.id === id) ?? ASSISTANTS[0];
}

export function carryAssistantIntoGlint(settings) {
    if (settings.get_user_value('assistant') === null)
        return;
    if (settings.get_boolean('magic-pointer-follows-assistant')) {
        const assistant = settings.get_string('assistant');
        // A locked key keeps the old pick for a later run.
        if (assistant !== '' && assistant !== settings.get_string('magic-pointer-assistant') &&
            !settings.set_string('magic-pointer-assistant', assistant))
            return;
    }
    settings.reset('assistant');
    settings.reset('magic-pointer-follows-assistant');
}

export function usesLocalAssistant(settings) {
    return glintAssistant(settings).id === 'local';
}

export function assistantIcon(provider) {
    return `icons/assistants/${provider.id === 'chatgpt' ? 'chatgpt-symbolic' : provider.id}.svg`;
}

// For desktop entries: ChatGPT's symbolic logo is a black glyph that no one recolors there,
// so it gets a copy on its own white disc that reads on any background.
export function assistantAppIcon(provider) {
    return provider.id === 'chatgpt' ? 'icons/assistants/chatgpt-app.svg' : assistantIcon(provider);
}

export function paletteRGB(provider) {
    return provider.palette.map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));
}

export function energyColors(provider) {
    return paletteRGB(provider);
}
