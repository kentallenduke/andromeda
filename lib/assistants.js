export const ASSISTANTS = [
    {id: 'gemini', name: 'Gemini', webUrl: 'https://gemini.google.com/app',
        palette: ['#1A73E8', '#4C8DF6', '#7CB4FF', '#3367D6']},
    {id: 'chatgpt', name: 'ChatGPT', webUrl: 'https://chatgpt.com/',
        palette: ['#FFFFFF', '#E6E6E6', '#F7F7F7', '#CFCFCF']},
    {id: 'claude', name: 'Claude', webUrl: 'https://claude.ai/new',
        palette: ['#D97757', '#E8966F', '#C8613F', '#F0A67F']},
];

export function paletteRGB(provider) {
    return provider.palette.map(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));
}

export function energyColors(provider) {
    return paletteRGB(provider);
}
