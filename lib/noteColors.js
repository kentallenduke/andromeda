// Note widget palettes in light and dark variants.
export const NOTE_COLORS = [
    ['default', 'Default', null, null],
    ['coral', 'Coral', '#faafa8', '#77172e'],
    ['peach', 'Peach', '#f39f76', '#692b17'],
    ['sand', 'Sand', '#fff8b8', '#7c4a03'],
    ['mint', 'Mint', '#e2f6d3', '#264d3b'],
    ['sage', 'Sage', '#b4ddd3', '#0c625d'],
    ['fog', 'Fog', '#d4e4ed', '#256377'],
    ['storm', 'Storm', '#aeccdc', '#284255'],
    ['dusk', 'Dusk', '#d3bfdb', '#472e5b'],
    ['blossom', 'Blossom', '#f6e2dd', '#6c394f'],
    ['clay', 'Clay', '#e9e3d4', '#4b443a'],
    ['chalk', 'Chalk', '#efeff1', '#232427'],
].map(([id, label, light, dark]) => ({id, label, light, dark}));

export const noteColorId = value => NOTE_COLORS.some(color => color.id === value) ? value : 'default';
export function noteSurface(color, light) {
    const fill = NOTE_COLORS.find(entry => entry.id === color)?.[light ? 'light' : 'dark'];
    return fill ? `background-color: ${fill}; color: ${light ? '#202124' : '#ffffff'};` : '';
}
