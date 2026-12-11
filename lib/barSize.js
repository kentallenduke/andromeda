export function barSizeFor(setting, monitor) {
    if (setting === 'normal')
        return 'normal';
    return setting === 'compact' || monitor.height <= 800 ? 'compact' : 'normal';
}

export function effectiveBarSetting(settings, sessionMode) {
    return sessionMode === 'gdm' ? 'auto' : settings.get_string('bar-size');
}
