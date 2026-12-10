export function badgeFontSize(graphemeCount) {
    if (graphemeCount <= 2)
        return 11;
    if (graphemeCount === 3)
        return 9;
    return 8;
}

export function inputModeSubtitle(properties = [], inInputMode = false) {
    for (const property of properties) {
        if (inInputMode && property.radio && property.checked && property.label)
            return property.label;
        const label = inputModeSubtitle(property.children, inInputMode || property.key === 'InputMode');
        if (label)
            return label;
    }
    return '';
}
