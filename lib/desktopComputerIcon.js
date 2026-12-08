export function desktopComputerIcon(chassis, iconName, laptopPath, hasIcon) {
    if (['laptop', 'convertible', 'tablet', 'handset'].includes(chassis))
        return laptopPath || 'computer';
    if (iconName && !/-symbolic(?:-ltr|-rtl)?$/.test(iconName) && hasIcon(iconName))
        return iconName;
    return 'computer';
}
