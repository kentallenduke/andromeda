export const BALL_SIZES = [
    {id: 'small', label: 'Small', diameter: 88},
    {id: 'medium', label: 'Medium', diameter: 128},
    {id: 'large', label: 'Large', diameter: 176},
    {id: 'xlarge', label: 'Extra large', diameter: 288},
];

export const BALL_COLORS = [
    {id: 'red', label: 'Red', highlight: '#FF6B5E', body: '#E53935', rim: '#9E1B16', seam: '#B71C1C'},
    {id: 'orange', label: 'Orange', highlight: '#FFB074', body: '#FB8C00', rim: '#B35900', seam: '#C26100'},
    {id: 'yellow', label: 'Yellow', highlight: '#FFF59D', body: '#FDD835', rim: '#B59A00', seam: '#C9A800'},
    {id: 'green', label: 'Green', highlight: '#8EE59A', body: '#43A047', rim: '#1B5E20', seam: '#2E7D32'},
    {id: 'blue', label: 'Blue', highlight: '#8AB4FF', body: '#1E88E5', rim: '#0D47A1', seam: '#1565C0'},
    {id: 'purple', label: 'Purple', highlight: '#D1A3FF', body: '#8E24AA', rim: '#4A148C', seam: '#6A1B9A'},
    {id: 'basketball', label: 'Basketball', highlight: '#FFB26B', body: '#E8711C', rim: '#9A3F0A', seam: '#1B1B1B'},
];

export const ballSize = config => BALL_SIZES.find(size => size.id === config?.ballSize) ?? BALL_SIZES[1];
export const ballColor = config => BALL_COLORS.find(color => color.id === config?.ballColor) ?? BALL_COLORS[0];
export const ballGravity = config => config?.lowGravity === true ? 2500 / 12 : 2500;
