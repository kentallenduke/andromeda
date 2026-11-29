const DEFAULT_CRITICAL_TEMPERATURE = 343;

export function driveName(vendor, model, id) {
    return [vendor?.trim(), model?.trim()].filter(Boolean).join(' ') || id?.trim() || 'Unknown drive';
}

export function kelvinToCelsius(kelvin) {
    return Math.round(kelvin - 273.15);
}

export function driveHealthState(ata, nvme, previous) {
    const warning = nvme?.warning;
    const nvmeFailing = Array.isArray(warning) ? warning.length > 0 : Number.isInteger(warning) && warning > 0;
    const failing = Boolean(ata.supported && ata.enabled && ata.failing) || nvmeFailing;
    let hot = false;
    if (nvme) {
        // A missing reading or pending threshold does not establish that the drive cooled.
        hot = nvme.temperature > 0 && nvme.threshold !== null
            ? nvme.temperature >= (nvme.threshold || DEFAULT_CRITICAL_TEMPERATURE)
            : previous?.hot ?? false;
    }
    return {failing, hot};
}

export function newDriveHealthAlerts(previous, current) {
    return ['failing', 'hot'].filter(state => current[state] && !previous?.[state]);
}
