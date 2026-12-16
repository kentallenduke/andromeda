// Stock drops a muted stream's slider to 0. Keep it at the volume unmuting returns to.
// Returns the function that restores stock.
export function keepMutedLevel(item) {
    const own = Object.getOwnPropertyDescriptor(item, '_changeSlider');
    const changeSlider = item._changeSlider;
    let active = true;
    // stock: ui/status/volume.js StreamSlider
    item._changeSlider = function (value) {
        changeSlider.call(this, active && this.stream?.is_muted ? this.getLevel() : value);
    };
    if (item.stream?.is_muted)
        item._changeSlider(0);
    return () => {
        active = false;
        if (own)
            Object.defineProperty(item, '_changeSlider', own);
        else
            delete item._changeSlider;
        if (item.stream?.is_muted)
            item._changeSlider(0);
    };
}

// Moving a muted slider unmutes it. A press that leaves the value alone, such as pulling
// a full slider further, changes nothing in stock, so unmute on release too.
export function unmuteOnRelease(stream, slider) {
    if (stream?.is_muted && slider.value > 0)
        stream.change_is_muted(false);
}
