export const GLASS_SIGMA = 36;
export const GLASS_LUMA = [0.2126, 0.7152, 0.0722];

export function glassLuminance(rgb) {
    return rgb.reduce((sum, channel, i) => sum + channel * GLASS_LUMA[i], 0);
}

export function glassCurve(rgb, dark) {
    const luma = glassLuminance(rgb);
    if (dark && luma > 90) {
        const next = 90 + 60 * (1 - Math.exp(-(luma - 90) / 60));
        return rgb.map(channel => channel * next / luma);
    }
    if (!dark && luma < 140) {
        const next = 140 - 50 * (1 - Math.exp(-(140 - luma) / 50));
        return rgb.map(channel => channel + (255 - channel) * (next - luma) / (255 - luma));
    }
    return rgb;
}

export function kawaseParams(sigma) {
    const levels = Math.max(1, Math.min(6, Math.floor(Math.log2(Math.max(2, sigma / 1.5)))));
    const offset = Math.max(1, sigma / 2 ** levels);
    return {levels, offset};
}

// Include the furthest tap and linear filtering at every level.
export function kawaseMargin(levels, offset) {
    return Math.ceil((offset * 0.5 + 0.5) * (2 ** levels - 1) +
        (offset + 0.5) * (2 ** (levels + 1) - 4) + 2);
}

export function captureRectangle(rect, view, scale, width, height, margin) {
    const left = (rect.x - view.x) * scale;
    const top = (rect.y - view.y) * scale;
    const right = left + rect.width * scale;
    const bottom = top + rect.height * scale;
    if (right <= 0 || bottom <= 0 || left >= width || top >= height)
        return null;
    return {x1: Math.max(0, Math.floor(left) - margin),
        y1: Math.max(0, Math.floor(top) - margin),
        x2: Math.min(width, Math.ceil(right) + margin),
        y2: Math.min(height, Math.ceil(bottom) + margin)};
}

export function damageRectangle(rect, area, view, scale) {
    const inset = Number(!Number.isInteger(scale));
    const left = rect.x - view.x;
    const top = rect.y - view.y;
    const right = left + rect.width;
    const bottom = top + rect.height;
    const x1 = Math.floor(left * scale) <= area.x1 ? area.x1 : Math.ceil((left + inset) * scale);
    const y1 = Math.floor(top * scale) <= area.y1 ? area.y1 : Math.ceil((top + inset) * scale);
    const x2 = Math.ceil(right * scale) >= area.x2 ? area.x2 : Math.floor((right - inset) * scale);
    const y2 = Math.ceil(bottom * scale) >= area.y2 ? area.y2 : Math.floor((bottom - inset) * scale);
    return x2 > x1 && y2 > y1 ? {x1, y1, x2, y2} : null;
}

export function roundCaptureSize(size) {
    return Math.ceil(size / 64) * 64;
}

export function reserveCaptureHeight(rect, allocated, reserved, {origin, padding, top, bottom, pin, fromBottom}) {
    const height = Math.max(rect.height, allocated, reserved);
    const fullHeight = height + padding;
    const pinnedTop = fromBottom ? pin - fullHeight : pin;
    const y = Math.max(top, Math.min(pinnedTop, bottom - fullHeight)) + rect.y - origin;
    return {...rect, height, y};
}

export class GlassChainPool {
    take(key) {
        if (this._idle?.key !== key)
            return null;
        const {chain} = this._idle;
        this.clear();
        return chain;
    }

    put(key, chain) {
        this._idle = {key, chain};
    }

    clear() {
        this._idle = null;
    }
}
