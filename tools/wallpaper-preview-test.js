import GLib from 'gi://GLib';

import {MAX_PREVIEW_APPS, MAX_PREVIEW_ICON_BYTES, iconMime, previewCss, statusSvg, taskbarSvg, taskbarWidth}
    from '../lib/wallpaperPreview.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const selectors = [...previewCss(24).matchAll(/^(.+?) \{/gm)].map(([, selector]) => selector);
assert(selectors.join('\n') === [
    'toolbarview > box > stack > box > overlay > widget + stack',
    'box.desktop-preview',
    'box.desktop-preview > box > picture',
    'box.desktop-preview label',
].join('\n'), 'Each wallpaper preview selector appears once');

for (const [n, width] of [[0, 24], [1, 35], [8, 112]]) {
    assert(taskbarWidth(n) === width, `The taskbar width for ${n} icons is ${width} px`);
    const size = `background-size: 12px 12px, 12px 12px, 12px 12px, 12px 12px, ${width}px 14px, 100% 14px, 100% 28px;`;
    assert(previewCss(taskbarWidth(n)).split(size).length === 2, `The CSS substitutes the ${width} px width once`);
}

assert(iconMime('/icons/app.svg') === 'image/svg+xml' && iconMime('/icons/app.png') === 'image/png' &&
    iconMime('/icons/app.xpm') === null && iconMime('/icons/app.svg.bak') === null, 'The preview accepts SVG and PNG files');

const svg = '<svg><path fill="#abc" stroke="#abc"/><path fill="#123456" style="fill:#DEF;stroke:#123456"/><path style="fill: #fed012"/></svg>';
const svgIcon = {mime: 'image/svg+xml', bytes: new TextEncoder().encode(svg)};
const pngIcon = {mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71])};
const status = statusSvg([svgIcon, svgIcon, svgIcon]);
const statusImages = svg => [...svg.matchAll(/<image x="(\d+)" y="0" width="16" height="16" href="data:image\/svg\+xml;base64,([^"]+)"/g)];
assert(status.includes('viewBox="0 0 100 16"') &&
    status.includes('<filter id="s"><feDropShadow dx="0" dy="0" stdDeviation="0.8" flood-color="#000" flood-opacity="0.45"/></filter>') &&
    status.includes('<g filter="url(#s)">') &&
    status.includes('<rect x="66" y="1.5" width="24" height="13" rx="4" fill="#18cc47"/>') &&
    /<path d="M7\.672,3\.375.+Z" transform="translate\(88\.4,3\.5\)" fill="#ffffff"\/>/.test(status),
'The status strip has the specified viewBox, shadow, charging battery and bolt');
const recolored = '<svg><path fill="#ffffff" stroke="#abc"/><path fill="#ffffff" style="fill:#ffffff;stroke:#123456"/><path style="fill: #ffffff"/></svg>';
const images = statusImages(status);
assert(images.map(([, x]) => x).join() === '0,22,44' && images.every(([, , data]) =>
    new TextDecoder().decode(GLib.base64_decode(data)) === recolored), 'Status icons are positioned and recolored before encoding');
assert(statusImages(statusSvg([null, svgIcon, null])).map(([, x]) => x).join() === '22',
    'Unreadable status icons leave their slots empty');

const empty = taskbarSvg([]);
assert(empty.includes('viewBox="0 0 24 14"') && !empty.includes('<image ') &&
    empty.includes('<rect x="2" y="3" width="15" height="8" rx="4" fill="#808080" fill-opacity="0.28"/>') &&
    empty.includes('<rect x="20.5" y="4" width="0.7" height="6" rx="0.35" fill="#808080" fill-opacity="0.6"/>') &&
    [...empty.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="0.85" fill="#808080"\/>/g)]
        .map(([, x, y]) => `${x}/${y}`).join() === '7.4/5.6,10.6/5.6,7.4/8.4,10.6/8.4',
'An empty taskbar renders only the launcher and divider');

const single = taskbarSvg([pngIcon]);
assert(single.includes('viewBox="0 0 35 14"') &&
    single.includes('<circle cx="28" cy="7" r="4.8" fill="#ffffff" stroke="#000" stroke-opacity="0.08" stroke-width="0.4"/>') &&
    single.includes('<image x="24.7" y="3.7" width="6.6" height="6.6" href="data:image/png;base64,iVBORw=="/>'),
'A single PNG favorite has the specified plate, position and data URI');

const full = taskbarSvg(Array(MAX_PREVIEW_APPS).fill(svgIcon));
assert(MAX_PREVIEW_APPS === 8 && full.includes('viewBox="0 0 112 14"') &&
    [...full.matchAll(/<circle cx="(\d+)" cy="7"/g)].map(([, x]) => x).join() === '28,39,50,61,72,83,94,105' &&
    [...full.matchAll(/<image x="([\d.]+)" y="3.7" width="6.6" height="6.6" href="data:image\/svg\+xml;base64,/g)]
        .map(([, x]) => x).join() === '24.7,35.7,46.7,57.7,68.7,79.7,90.7,101.7' &&
    taskbarSvg([...Array(8).fill(svgIcon), pngIcon]) === full,
'The taskbar places and embeds only the first eight favorites');

assert(MAX_PREVIEW_ICON_BYTES === 256 * 1024, 'The size cap is 256 KiB');
const large = {mime: 'image/png', bytes: new Uint8Array(MAX_PREVIEW_ICON_BYTES + 1)};
const exact = {mime: 'image/png', bytes: new Uint8Array(MAX_PREVIEW_ICON_BYTES)};
assert(taskbarSvg([null, large, {...pngIcon, mime: 'image/x-xpixmap'}, pngIcon]) === single &&
    taskbarSvg([...Array(8).fill(null), pngIcon]) === empty && taskbarSvg([exact]).includes('viewBox="0 0 35 14"'),
'Skipped icons use no taskbar space, the first-eight limit precedes skipping, and the size cap is inclusive');

print('wallpaper preview: PASS (CSS and SVG layout, recoloring, and icon limits)');
