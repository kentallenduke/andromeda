// Pure pixel work, shared with the display-free GJS test. The caller advances this
// iterator from idles. Input is straight RGB(A), normally rasterized at 256 px.
const clamp = value => Math.max(0, Math.min(1, value));
const f32 = Math.fround;

function lanczos(x) {
    if (x === 0)
        return 1;
    if (Math.abs(x) >= 3)
        return 0;
    return Math.sin(Math.PI * x) / (Math.PI * x) *
        Math.sin(Math.PI * x / 3) / (Math.PI * x / 3);
}

function coefficients(input, output) {
    const scale = input / output, filterScale = Math.max(1, scale);
    return Array.from({length: output}, (_, i) => {
        const centre = (i + 0.5) * scale, support = 3 * filterScale;
        const start = Math.max(0, Math.trunc(centre - support + 0.5));
        const end = Math.min(input, Math.trunc(centre + support + 0.5));
        const weights = Array.from({length: end - start}, (_unused, x) =>
            lanczos((x + start - centre + 0.5) / filterScale));
        const sum = weights.reduce((total, weight) => total + weight, 0);
        // Pillow's L-mode LANCZOS uses signed, 22-bit fixed-point coefficients.
        return {start, weights: weights.map(weight => {
            const value = weight / sum * 2 ** 22;
            return Math.trunc(value + (value < 0 ? -0.5 : 0.5));
        })};
    });
}

function roundEven(value) {
    const floor = Math.floor(value);
    return value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
}

// Float32 input is straight ink in [0, 1]; byte input is an already rasterized
// mask. Keep Pillow's crop threshold, quantization and separable Lanczos passes.
function* fitMask(ink, width, height, glyphBox, longSide = Math.trunc(glyphBox), centre = null) {
    const size = Math.trunc(glyphBox), bytes = ink instanceof Uint8Array;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (ink[y * width + x] > (bytes ? 255 * 0.05 : 0.05)) {
                left = Math.min(left, x);
                top = Math.min(top, y);
                right = Math.max(right, x);
                bottom = Math.max(bottom, y);
            }
        }
        if (y % 16 === 15)
            yield;
    }
    const bounds = right < left ? null : {x: left, y: top, width: right - left + 1, height: bottom - top + 1};
    if (!bounds)
        return {mask: new Uint8Array(size * size), size, bounds};
    let crop = bounds;
    if (centre) {
        const halfWidth = Math.max(centre.x - left, right + 1 - centre.x);
        const halfHeight = Math.max(centre.y - top, bottom + 1 - centre.y);
        const x = Math.floor(centre.x - halfWidth), y = Math.floor(centre.y - halfHeight);
        crop = {x, y, width: Math.ceil(centre.x + halfWidth) - x, height: Math.ceil(centre.y + halfHeight) - y};
    }
    const result = yield* resampleMask(ink, width, height, size, crop, longSide);
    return {...result, bounds};
}

function* resampleMask(ink, width, height, size, crop, longSide) {
    const bytes = ink instanceof Uint8Array;
    const {x: left, y: top, width: w, height: h} = crop;
    const scale = longSide / Math.max(w, h);
    const outWidth = Math.max(1, roundEven(w * scale)), outHeight = Math.max(1, roundEven(h * scale));
    const horizontal = coefficients(w, outWidth), vertical = coefficients(h, outHeight);
    const intermediate = new Uint8Array(outWidth * h);
    const byte = value => Math.max(0, Math.min(255, Math.floor((value + 2 ** 21) / 2 ** 22)));
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < outWidth; x++) {
            const {start, weights} = horizontal[x];
            let value = 0;
            for (let k = 0; k < weights.length; k++) {
                const sx = left + start + k, sy = y + top;
                const alpha = sx >= 0 && sx < width && sy >= 0 && sy < height ? ink[sy * width + sx] : 0;
                value += (bytes ? alpha : Math.trunc(f32(alpha * 255))) * weights[k];
            }
            intermediate[y * outWidth + x] = byte(value);
        }
        if (y % 16 === 15)
            yield;
    }
    const mask = new Uint8Array(size * size);
    const offsetX = Math.floor((size - outWidth) / 2), offsetY = Math.floor((size - outHeight) / 2);
    for (let y = 0; y < outHeight; y++) {
        const {start, weights} = vertical[y];
        for (let x = 0; x < outWidth; x++) {
            if (y + offsetY < 0 || y + offsetY >= size || x + offsetX < 0 || x + offsetX >= size)
                continue;
            let value = 0;
            for (let k = 0; k < weights.length; k++)
                value += intermediate[(start + k) * outWidth + x] * weights[k];
            mask[(y + offsetY) * size + x + offsetX] = byte(value);
        }
        if (y % 16 === 15)
            yield;
    }
    return {mask, size};
}

export function* normaliseMask(mask, width, height, plateBounds = null) {
    const centre = plateBounds ? {x: plateBounds.x + plateBounds.width / 2,
        y: plateBounds.y + plateBounds.height / 2} : null;
    return yield* fitMask(mask, width, height, 256, 220, centre);
}

// Preserve the normalized center and full-size line art. Only shrink when the
// stroke floor has grown beyond the original 220 px extent.
export function* fitThemedMask(mask, glyphBox) {
    let extent = 220;
    for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++) {
            if (mask[y * 256 + x] > 255 * 0.05)
                extent = Math.max(extent, 2 * Math.max(128 - x, x + 1 - 128, 128 - y, y + 1 - 128));
        }
        if (y % 16 === 15)
            yield;
    }
    return yield* resampleMask(mask, 256, 256, Math.trunc(glyphBox),
        {x: 0, y: 0, width: 256, height: 256}, roundEven(256 * glyphBox / extent));
}

// Felzenszwalb–Huttenlocher: the lower envelope of squared-distance parabolas.
function distanceTransform(input, output, length, sites, edges) {
    let k = 0;
    sites[0] = 0;
    edges[0] = -Infinity;
    edges[1] = Infinity;
    for (let q = 1; q < length; q++) {
        let p = sites[k];
        let crossing = (input[q] + q * q - input[p] - p * p) / (2 * (q - p));
        while (crossing <= edges[k]) {
            p = sites[--k];
            crossing = (input[q] + q * q - input[p] - p * p) / (2 * (q - p));
        }
        sites[++k] = q;
        edges[k] = crossing;
        edges[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < length; q++) {
        while (edges[k + 1] < q)
            k++;
        output[q] = (q - sites[k]) ** 2 + input[sites[k]];
    }
}

export function* insideDistance(mask, width, height, outside = false) {
    // Inside distances use a zero border. Inverting a component for dilation
    // needs a solid border, so the canvas edge never becomes a dilation seed.
    const paddedWidth = width + 2, paddedHeight = height + 2;
    const columns = new Float64Array(paddedWidth * paddedHeight);
    const border = outside ? 1e12 : 0;
    if (outside)
        columns.fill(border);
    const length = Math.max(paddedWidth, paddedHeight);
    const input = new Float64Array(length), output = new Float64Array(length);
    const sites = new Int32Array(length), edges = new Float64Array(length + 1);
    for (let x = 0; x < width; x++) {
        input[0] = input[paddedHeight - 1] = border;
        for (let y = 0; y < height; y++)
            // Finite infinity avoids undefined intersections between empty sites.
            input[y + 1] = mask[y * width + x] >= 255 * 0.5 ? 1e12 : 0;
        distanceTransform(input, output, paddedHeight, sites, edges);
        for (let y = 0; y < paddedHeight; y++)
            columns[y * paddedWidth + x + 1] = output[y];
        if (x % 16 === 15)
            yield;
    }
    const distance = new Float64Array(mask.length);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < paddedWidth; x++)
            input[x] = columns[(y + 1) * paddedWidth + x];
        distanceTransform(input, output, paddedWidth, sites, edges);
        for (let x = 0; x < width; x++)
            distance[y * width + x] = Math.sqrt(output[x + 1]);
        if (y % 16 === 15)
            yield;
    }
    return distance;
}

function* fillSmallHoles(mask, width, height, radius) {
    const filled = new Uint8Array(mask.length), background = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
        filled[i] = mask[i] >= 255 * 0.5 ? 255 : 0;
        background[i] = filled[i] ? 0 : 255;
        if (i % 4096 === 4095)
            yield;
    }
    const distance = Number.isFinite(radius) ? yield* insideDistance(background, width, height) : null;
    const details = new Uint8Array(mask.length), visited = new Uint8Array(mask.length);
    const queue = new Int32Array(mask.length);
    let head = 0, tail = 0;
    const visit = i => {
        if (background[i] && !visited[i]) {
            visited[i] = 1;
            queue[tail++] = i;
        }
    };
    let work = 0;
    for (let seed = 0; seed < mask.length; seed++) {
        if (++work % 4096 === 0)
            yield;
        if (!background[seed] || visited[seed])
            continue;
        head = tail = 0;
        visit(seed);
        let border = false, maxDistance = 0;
        while (head < tail) {
            const i = queue[head++], x = i % width, y = Math.floor(i / width);
            border ||= x === 0 || x === width - 1 || y === 0 || y === height - 1;
            maxDistance = Math.max(maxDistance, distance?.[i] ?? 0);
            if (x > 0)
                visit(i - 1);
            if (x < width - 1)
                visit(i + 1);
            if (y > 0)
                visit(i - width);
            if (y < height - 1)
                visit(i + width);
            if (++work % 4096 === 0)
                yield;
        }
        // Fill seam holes too, but only wider holes become solid detail marks.
        // Infinite radius collects all original holes for crack closing.
        if (!border && maxDistance <= 1.5 * radius) {
            for (let i = 0; i < tail; i++) {
                filled[queue[i]] = 255;
                if (!distance || maxDistance >= 4)
                    details[queue[i]] = 255;
                if (++work % 4096 === 0)
                    yield;
            }
        }
    }
    return {filled, details};
}

export function* closeOutsideCracks(mask, preserveHoles = true) {
    // An infinite radius collects every original hole before closing the cracks.
    const holes = preserveHoles ? (yield* fillSmallHoles(mask, 256, 256, Infinity)).details : null;
    const background = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
        background[i] = mask[i] >= 255 * 0.5 ? 0 : 255;
        if (i % 4096 === 4095)
            yield;
    }
    const outsideDistance = yield* insideDistance(background, 256, 256);
    const dilated = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
        dilated[i] = !background[i] || outsideDistance[i] <= 6 ? 255 : 0;
        if (i % 4096 === 4095)
            yield;
    }
    const distance = yield* insideDistance(dilated, 256, 256);
    for (let i = 0; i < mask.length; i++) {
        dilated[i] = distance[i] > 6 && !holes?.[i] ? 255 : 0;
        if (i % 4096 === 4095)
            yield;
    }
    return dilated;
}

function* ridgeWidth(distance, width, height) {
    const ridges = [];
    for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
            const d = distance[y * width + x];
            if (d <= 1)
                continue;
            let maximum = 0;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++)
                    maximum = Math.max(maximum, distance[(y + dy) * width + x + dx]);
            }
            if (d >= maximum)
                ridges.push(d);
        }
        if (y % 16 === 15)
            yield;
    }
    ridges.sort((a, b) => a - b);
    const middle = Math.floor(ridges.length / 2);
    return ridges.length ? ridges[middle] + ridges[Math.floor((ridges.length - 1) / 2)] : 0;
}

function* guardHoleGrowth(background, distance, width, height, inradius) {
    const visited = new Uint8Array(background.length), queue = new Int32Array(background.length);
    let head = 0, tail = 0, work = 0;
    const visit = i => {
        if (background[i] && !visited[i]) {
            visited[i] = 1;
            queue[tail++] = i;
        }
    };
    for (let seed = 0; seed < background.length; seed++) {
        if (++work % 4096 === 0)
            yield;
        if (!background[seed] || visited[seed])
            continue;
        head = tail = 0;
        visit(seed);
        let border = false, maximum = 0;
        while (head < tail) {
            const i = queue[head++], x = i % width, y = Math.floor(i / width);
            border ||= x === 0 || x === width - 1 || y === 0 || y === height - 1;
            maximum = Math.max(maximum, distance[i]);
            if (x > 0)
                visit(i - 1);
            if (x < width - 1)
                visit(i + 1);
            if (y > 0)
                visit(i - width);
            if (y < height - 1)
                visit(i + width);
            if (++work % 4096 === 0)
                yield;
        }
        if (border)
            continue;
        // Eroding this hole by at most maximum - inradius leaves a core with
        // the required clearance. Already smaller holes cannot shrink at all.
        const growth = Math.max(0, maximum - inradius);
        for (let j = 0; j < tail; j++) {
            const i = queue[j];
            if (distance[i] > growth)
                distance[i] = Infinity;
            if (++work % 4096 === 0)
                yield;
        }
    }
}

function* matchStrokes(mask, radius, {ring = null, thin = false} = {}) {
    const labels = new Int32Array(mask.length), queue = new Int32Array(mask.length);
    const components = [];
    let head = 0, tail = 0, work = 0;
    for (let seed = 0; seed < mask.length; seed++) {
        if (++work % 4096 === 0)
            yield;
        if (mask[seed] < 128 || labels[seed])
            continue;
        const label = components.length + 1, start = tail;
        let left = 256, top = 256, right = 0, bottom = 0;
        labels[seed] = label;
        queue[tail++] = seed;
        while (head < tail) {
            const i = queue[head++], x = i % 256, y = Math.floor(i / 256);
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = x + dx, ny = y + dy, n = ny * 256 + nx;
                    if (nx < 0 || nx >= 256 || ny < 0 || ny >= 256 || labels[n] || mask[n] < 128)
                        continue;
                    labels[n] = label;
                    queue[tail++] = n;
                }
            }
            if (++work % 4096 === 0)
                yield;
        }
        components.push({label, start, end: tail, left, top, right, bottom});
    }
    const glyph = new Uint8Array(mask.length);
    for (const {start, end} of components) {
        if (end - start < 12)
            continue;
        for (let j = start; j < end; j++) {
            glyph[queue[j]] = 255;
            if (++work % 4096 === 0)
                yield;
        }
    }
    const gap = 0.6 * radius;
    for (const {label, start, end, left, top, right, bottom} of components) {
        if (end - start < 12)
            continue;
        // A local canvas keeps disconnected letters and line fragments cheap;
        // each component gets its own ridge median and Euclidean dilation.
        const width = right - left + 3, height = bottom - top + 3;
        const component = new Uint8Array(width * height);
        for (let j = start; j < end; j++) {
            const i = queue[j];
            component[(Math.floor(i / 256) - top + 1) * width + i % 256 - left + 1] = 255;
            if (++work % 4096 === 0)
                yield;
        }
        const distance = yield* insideDistance(component, width, height);
        const strokeWidth = yield* ridgeWidth(distance, width, height);
        if (thin && strokeWidth > radius) {
            const erosion = (strokeWidth - radius) / 2;
            let remaining = 0;
            for (let i = 0; i < component.length; i++) {
                remaining += distance[i] > erosion ? 1 : 0;
                if (++work % 4096 === 0)
                    yield;
            }
            // Fragile components keep their original shape rather than losing
            // most of their area or disappearing during weight correction.
            if (remaining >= 0.4 * (end - start)) {
                for (let j = start; j < end; j++) {
                    const i = queue[j];
                    const local = (Math.floor(i / 256) - top + 1) * width + i % 256 - left + 1;
                    glyph[i] = distance[local] > erosion ? 255 : 0;
                    if (++work % 4096 === 0)
                        yield;
                }
            }
            continue;
        }
        const dilation = (radius - strokeWidth) / 2;
        if (dilation <= 0)
            continue;
        for (let i = 0; i < component.length; i++) {
            component[i] = component[i] ? 0 : 255;
            if (++work % 4096 === 0)
                yield;
        }
        // Include every competing seed within dilation + gap of a candidate
        // pixel, even when it lies outside this component's growth bounds.
        const padding = Math.ceil(2 * dilation + gap), w = width + 2 * padding, h = height + 2 * padding;
        const background = new Uint8Array(w * h).fill(255);
        for (let y = 0; y < height; y++) {
            background.set(component.subarray(y * width, (y + 1) * width), (y + padding) * w + padding);
            if (y % 16 === 15)
                yield;
        }
        const outsideDistance = yield* insideDistance(background, w, h, true);
        yield* guardHoleGrowth(background, outsideDistance, w, h, 0.3 * radius);
        const others = new Uint8Array(w * h).fill(255);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const nx = left - 1 - padding + x, ny = top - 1 - padding + y;
                if (nx < 0 || nx >= 256 || ny < 0 || ny >= 256)
                    continue;
                const i = ny * 256 + nx, otherLabel = labels[i];
                const other = components[otherLabel - 1];
                if (otherLabel !== label && other && other.end - other.start >= 12 || ring?.[i] >= 128)
                    others[y * w + x] = 0;
            }
            if (y % 16 === 15)
                yield;
        }
        const otherDistance = yield* insideDistance(others, w, h, true);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const nx = left - 1 - padding + x, ny = top - 1 - padding + y;
                const d = outsideDistance[y * w + x];
                if (nx >= 0 && nx < 256 && ny >= 0 && ny < 256 &&
                    d <= dilation && d + gap <= otherDistance[y * w + x])
                    glyph[ny * 256 + nx] = 255;
            }
            if (y % 16 === 15)
                yield;
        }
    }
    return glyph;
}

function* closeRingGaps(mask, radius) {
    const closed = yield* closeOutsideCracks(mask, false);
    const visited = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
    let work = 0;
    for (let seed = 0; seed < mask.length; seed++) {
        if (++work % 4096 === 0)
            yield;
        if (!closed[seed] || mask[seed] || visited[seed])
            continue;
        let head = 0, tail = 1, left = 256, top = 256, right = 0, bottom = 0;
        queue[0] = seed;
        visited[seed] = 1;
        while (head < tail) {
            const i = queue[head++], x = i % 256, y = Math.floor(i / 256);
            left = Math.min(left, x);
            top = Math.min(top, y);
            right = Math.max(right, x);
            bottom = Math.max(bottom, y);
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = x + dx, ny = y + dy, n = ny * 256 + nx;
                    if (nx < 0 || nx >= 256 || ny < 0 || ny >= 256 ||
                        !closed[n] || mask[n] || visited[n])
                        continue;
                    visited[n] = 1;
                    queue[tail++] = n;
                }
            }
            if (++work % 4096 === 0)
                yield;
        }
        // Seal only local gaps that fit within one stroke width. Closing long
        // channels would fill the intended hollow interiors of narrow limbs.
        if (Math.max(right - left + 1, bottom - top + 1) > radius)
            continue;
        for (let j = 0; j < tail; j++) {
            mask[queue[j]] = 255;
            if (++work % 4096 === 0)
                yield;
        }
    }
    return mask;
}

export function* outlineMask(mask, {monochrome = false} = {}) {
    const shape = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
        shape[i] = mask[i] >= 255 * (monochrome ? 0.25 : 0.5) ? 255 : 0;
        if (i % 4096 === 4095)
            yield;
    }
    const closed = yield* closeOutsideCracks(shape);
    const distance = yield* insideDistance(closed, 256, 256);
    let ink = 0, solid = 0;
    for (let i = 0; i < mask.length; i++) {
        ink += closed[i] ? 1 : 0;
        solid += distance[i] > 8 ? 1 : 0;
        if (i % 4096 === 4095)
            yield;
    }
    const solidShare = ink ? solid / ink : 0;
    const radius = 21.6;
    if (solidShare <= 0.55) {
        const glyph = yield* matchStrokes(shape, radius, {thin: true});
        return {mask: glyph, solidShare, hollow: 0, outlined: false};
    }
    const {filled, details} = yield* fillSmallHoles(closed, 256, 256, radius);
    const filledDistance = yield* insideDistance(filled, 256, 256);
    let area = 0, interior = 0;
    for (let i = 0; i < mask.length; i++) {
        area += filled[i] ? 1 : 0;
        interior += filled[i] && filledDistance[i] > radius ? 1 : 0;
        if (i % 4096 === 4095)
            yield;
    }
    const hollow = area ? interior / area : 0;
    if (hollow < 0.12)
        return {mask: shape, solidShare, hollow, outlined: false};
    let glyph = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) {
        glyph[i] = filled[i] && filledDistance[i] <= radius ? 255 : 0;
        if (i % 4096 === 4095)
            yield;
    }
    glyph = yield* closeRingGaps(glyph, radius);
    const thickenedDetails = yield* matchStrokes(details, radius, {ring: glyph});
    for (let i = 0; i < mask.length; i++) {
        glyph[i] = Math.max(thickenedDetails[i], glyph[i]);
        if (i % 4096 === 4095)
            yield;
    }
    return {mask: glyph, solidShare, hollow, outlined: true};
}

export function* generateThemedMask({pixels, width, height, channels = 4, rowstride = width * channels}, glyphBox,
    {monochrome = false} = {}) {
    const size = Math.trunc(glyphBox);
    if (!Number.isFinite(glyphBox) || size < 1 || width < 5 || height < 5 ||
        ![3, 4].includes(channels) || pixels.length < (height - 1) * rowstride + width * channels)
        throw new Error('Invalid themed glyph source or size');
    const alpha = new Uint8Array(width * height);
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const a = channels === 4 ? pixels[y * rowstride + x * channels + 3] : 255;
            alpha[y * width + x] = a;
            if (a >= 255 * 0.5) {
                left = Math.min(left, x);
                top = Math.min(top, y);
                right = Math.max(right, x);
                bottom = Math.max(bottom, y);
            }
        }
        if (y % 16 === 15)
            yield;
    }
    const alphaDistance = monochrome ? null : yield* insideDistance(alpha, width, height);
    const band = [], background = [0, 0, 0];
    if (!monochrome) {
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const d = alphaDistance[y * width + x];
                if (d < 3 || d > 6)
                    continue;
                const i = y * rowstride + x * channels;
                band.push(i);
                for (let c = 0; c < 3; c++)
                    background[c] += pixels[i + c] / 255;
            }
            if (y % 16 === 15)
                yield;
        }
    }
    for (let c = 0; c < 3; c++)
        background[c] /= band.length || 1;
    let close = 0;
    for (let j = 0; j < band.length; j++) {
        const i = band[j];
        if (Math.max(...background.map((value, c) => Math.abs(pixels[i + c] / 255 - value))) < 0.12)
            close++;
        if (j % 4096 === 4095)
            yield;
    }
    const plate = band.length > 50 && close / band.length >= 0.8;
    const plateBounds = plate ? {x: left, y: top, width: right - left + 1, height: bottom - top + 1} : null;
    const ink = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            const a = f32(alpha[y * width + x] / 255);
            if (monochrome) {
                ink[y * width + x] = a;
                continue;
            }
            if (plate && alphaDistance[y * width + x] < 3)
                continue;
            const r = f32(pixels[i] / 255), g = f32(pixels[i + 1] / 255), b = f32(pixels[i + 2] / 255);
            const d = Math.max(
                Math.abs(f32(r - background[0])), Math.abs(f32(g - background[1])),
                Math.abs(f32(b - background[2])));
            const t = plate ? clamp(f32(f32(d - f32(0.12)) / f32(0.2)))
                : clamp(f32(f32(f32(0.94) - Math.min(r, g, b)) / f32(0.14)));
            ink[y * width + x] = f32(a * f32(f32(t * t) * f32(3 - f32(2 * t))));
        }
        if (y % 16 === 15)
            yield;
    }
    const normalised = yield* normaliseMask(ink, width, height, plateBounds);
    const glyph = yield* outlineMask(normalised.mask, {monochrome});
    const fitted = yield* fitThemedMask(glyph.mask, glyphBox);
    return {...glyph, ...fitted, plate, plateBounds, bounds: normalised.bounds};
}
