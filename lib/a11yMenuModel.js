const ICONS = [
    {file: 'andromeda-contrast-symbolic.svg'},
    {file: 'andromeda-zoom-symbolic.svg'},
    {file: 'andromeda-large-text-symbolic.svg'},
    {name: 'accessibility-screen-reader-symbolic'},
    {file: 'andromeda-keyboard-symbolic.svg'},
    {name: 'accessibility-visual-alerts-symbolic'},
    {name: 'accessibility-sticky-keys-symbolic'},
    {name: 'accessibility-slow-keys-symbolic'},
    {name: 'accessibility-bounce-keys-symbolic'},
    {name: 'accessibility-mouse-keys-symbolic'},
];

export function stockA11yRowIndices(switches, separatorIndex) {
    return switches.slice(0, separatorIndex)
        .flatMap((isSwitch, index) => isSwitch ? [index] : [])
        .slice(-ICONS.length);
}

export function a11yRowStyles(count) {
    return ICONS.slice(0, count).map((icon, index, icons) => {
        let cornerClass = '';
        if (icons.length === 1)
            cornerClass = 'andromeda-a11y-only';
        else if (index === 0)
            cornerClass = 'andromeda-a11y-first';
        else if (index === icons.length - 1)
            cornerClass = 'andromeda-a11y-last';
        return {icon, cornerClass};
    });
}
