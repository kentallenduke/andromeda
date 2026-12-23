import Clutter from 'gi://Clutter';

// Desktop content excludes the shared 8dp inset. Spans, when supplied by the
// host, also account for grids with extra space between cells.
export function widgetContentScale(width, height, defaultW, defaultH, spans = null) {
    return Math.max(1, Math.min(2, (spans?.w ?? (width + 16) / 96) / defaultW,
        (spans?.h ?? (height + 16) / 96) / defaultH));
}

// Loose grids still keep one centered composition after the span scale caps at 2.
export function widgetContentBox(width, height, defaultW, defaultH, spans = null,
    maxWidth = defaultW * 96 - 16, maxHeight = defaultH * 96 - 16) {
    const factor = widgetContentScale(width, height, defaultW, defaultH, spans);
    const w = Math.min(width, maxWidth * factor), h = Math.min(height, maxHeight * factor);
    return {x: (width - w) / 2, y: (height - h) / 2, width: w, height: h, factor};
}

// The one-row At a Glance: every width is a clamp, so only the weekday switch can jump.
export function glanceRowLayout({width, gap, fullDate, shortDate, weatherNeed, eventNeed, eventMin, wholeWeather = false}) {
    const share = remaining => remaining * 23 / 68;
    const dateGap = date => Math.min(gap, (width - date - eventMin) / 4);
    const usualDate = Math.min(width - eventMin, Math.max(fullDate, (width - gap * 2) * 0.32));
    const usualRemaining = width - usualDate - dateGap(usualDate) * 2;
    if (weatherNeed === null)
        weatherNeed = Math.min(usualRemaining - eventMin, share(usualRemaining));
    const needs = weatherNeed + eventNeed;
    // The widest date that leaves room for both needs and its own gaps (usual or Join-compressed).
    const room = Math.max(width - needs - gap * 2, width + eventMin - needs * 2);
    const full = Math.min(fullDate, usualDate);
    const short = room < full && shortDate < fullDate;
    const date = short ? Math.min(shortDate, full) : Math.max(full, Math.min(usualDate, room));
    const spacing = Math.min(dateGap(date), Math.max(gap / 2, (width - date - needs) / 2));
    const remaining = width - date - spacing * 2;
    const weather = Math.min(remaining - eventMin,
        Math.max(weatherNeed, Math.min(share(remaining), remaining - eventNeed)));
    if (wholeWeather && (weather < weatherNeed || remaining < needs)) {
        // Recover both the weather's width and its gap. Give the date room for
        // its weekday again if that still leaves the full event status.
        const dateBudget = Math.max(0, width - Math.max(eventNeed, eventMin));
        const singleGap = Math.min(gap, Math.max(0, dateBudget - Math.min(shortDate, full)));
        const short = dateBudget - singleGap < full && shortDate < fullDate;
        const date = Math.min(short ? shortDate : usualDate, dateBudget - singleGap);
        return {short, date, gap: singleGap, weather: 0, event: width - date - singleGap};
    }
    return {short, date, gap: spacing, weather, event: remaining - weather};
}

// Scale the whole subtree, including its native icons, CSS spacing and padding.
// Only child allocation and compositor transforms change during allocation.
export function allocateScaled(actor, box, unit, factor = 1) {
    actor.allocate(new Clutter.ActorBox({x1: box.x * unit, y1: box.y * unit,
        x2: (box.x + box.width / factor) * unit, y2: (box.y + box.height / factor) * unit}));
    actor.set_scale(factor, factor);
}
