// Input idle, startup, fullscreen, modal and overview visibility are shared
// with styleWarmup. These are the additional gates for constructing views.
export function canPrebuildOverview({user, locked, monitors, gesture, dragging, half, snap, hiding}) {
    return user && !locked && monitors > 0 && !gesture && !dragging && !half && !snap && !hiding;
}

export function canKeepOverview(flags) {
    return Object.values(flags).every(Boolean);
}

// Membership changes and reorders invalidate by signal. Check geometry and
// settings again at handoff, including changes that keep the monitor count.
export function overviewSignature({count, active, names, primary, primaryOnly, monitors, workAreas, width, height, scale, textScale}) {
    return JSON.stringify([count, active, names, primary, primaryOnly, width, height, scale, textScale,
        monitors.map(({x, y, width, height, geometry_scale}) => [x, y, width, height, geometry_scale]),
        workAreas.map(({x, y, width, height}) => [x, y, width, height])]);
}

// Stock replaces the array on hide and on every rebuild. Before assembly
// the original empty array must still belong to the display.
export function canReuseOverview(build, views, signature) {
    return build.views === views && build.signature === signature;
}
