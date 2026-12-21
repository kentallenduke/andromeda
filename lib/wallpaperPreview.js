import GLib from 'gi://GLib';

export const PREVIEW_CSS_FILE = 'andromeda-wallpaper-preview.css';
export const PREVIEW_STATUS_FILE = 'andromeda-preview-status.svg';
export const PREVIEW_TASKBAR_FILE = 'andromeda-preview-taskbar.svg';
export const MAX_PREVIEW_APPS = 8;
export const MAX_PREVIEW_ICON_BYTES = 256 * 1024;

const SVG_MIME = 'image/svg+xml';
const PNG_MIME = 'image/png';
const BOLT = 'M7.672,3.375L4.302,3.375L5.038,0.563C5.113,0.281 4.91,0 4.633,0C4.515,0 4.398,0.056 4.324,0.146L0.09,5.051C-0.102,5.276 0.047,5.625 0.335,5.625L3.705,5.625L2.969,8.438C2.895,8.719 3.097,9 3.374,9C3.492,9 3.609,8.944 3.684,8.854L7.917,3.949C8.109,3.724 7.96,3.375 7.672,3.375Z';

export function iconMime(filename) {
    if (filename.endsWith('.svg'))
        return SVG_MIME;
    if (filename.endsWith('.png'))
        return PNG_MIME;
    return null;
}

export function taskbarWidth(n) {
    return n === 0 ? 24 : 28 + 11 * (n - 1) + 7;
}

export function previewCss(taskbarWidth) {
    return `toolbarview > box > stack > box > overlay > widget + stack {
  background-image:
    radial-gradient(circle at 100% 100%, transparent 11.5px, @window_bg_color 12px),
    radial-gradient(circle at 0 100%, transparent 11.5px, @window_bg_color 12px),
    radial-gradient(circle at 100% 0, transparent 11.5px, @window_bg_color 12px),
    radial-gradient(circle at 0 0, transparent 11.5px, @window_bg_color 12px),
    url("${PREVIEW_TASKBAR_FILE}"),
    linear-gradient(@window_bg_color, @window_bg_color),
    linear-gradient(to bottom, rgba(0, 0, 0, 0.24), rgba(0, 0, 0, 0.04) 70%, transparent);
  background-size: 12px 12px, 12px 12px, 12px 12px, 12px 12px, ${taskbarWidth}px 14px, 100% 14px, 100% 28px;
  background-position: left top, right top, left bottom, right bottom, center bottom, center bottom, center top;
  background-repeat: no-repeat; }
box.desktop-preview {
  background: none; padding: 2px 8px 0 8px;
  background-image: url("${PREVIEW_STATUS_FILE}"); background-origin: content-box;
  background-size: 50px 8px; background-position: right center; background-repeat: no-repeat; }
box.desktop-preview > box > picture { opacity: 0; }
box.desktop-preview label { margin-left: -43px; margin-right: 320px; text-shadow: 0 0 2px rgba(0, 0, 0, 0.6); }
`;
}

function image({mime, bytes}, x, y, size) {
    return `<image x="${x}" y="${y}" width="${size}" height="${size}" href="data:${mime};base64,${GLib.base64_encode(bytes)}"/>`;
}

export function statusSvg(icons) {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    const images = icons.flatMap((icon, i) => {
        if (icon?.mime !== SVG_MIME)
            return [];
        const white = decoder.decode(icon.bytes)
            .replace(/(\bfill(?:\s*=\s*["']|\s*:\s*))#(?:[\da-f]{6}|[\da-f]{3})(?![\da-f])/gi, '$1#ffffff');
        return image({mime: SVG_MIME, bytes: encoder.encode(white)}, 22 * i, 0, 16);
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="16" viewBox="0 0 100 16">
  <defs>
    <filter id="s"><feDropShadow dx="0" dy="0" stdDeviation="0.8" flood-color="#000" flood-opacity="0.45"/></filter>
    <filter id="w"><feFlood flood-color="#ffffff"/><feComposite in2="SourceAlpha" operator="in"/></filter>
  </defs>
  <g filter="url(#s)">
    <g filter="url(#w)">
      ${images.join('\n      ')}
    </g>
    <rect x="66" y="1.5" width="24" height="13" rx="4" fill="#18cc47"/>
    <path d="${BOLT}" transform="translate(88.4,3.5)" fill="#ffffff"/>
  </g>
</svg>
`;
}

export function taskbarSvg(icons) {
    const apps = icons.slice(0, MAX_PREVIEW_APPS).filter(icon => icon &&
        (icon.mime === SVG_MIME || icon.mime === PNG_MIME) &&
        icon.bytes.length > 0 && icon.bytes.length <= MAX_PREVIEW_ICON_BYTES);
    const width = taskbarWidth(apps.length);
    const pins = apps.map((icon, i) => {
        const x = 28 + 11 * i;
        return `  <circle cx="${x}" cy="7" r="4.8" fill="#ffffff" stroke="#000" stroke-opacity="0.08" stroke-width="0.4"/>
  ${image(icon, (x - 3.3).toFixed(1), 3.7, 6.6)}`;
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="14" viewBox="0 0 ${width} 14">
  <rect x="2" y="3" width="15" height="8" rx="4" fill="#808080" fill-opacity="0.28"/>
  <circle cx="7.4" cy="5.6" r="0.85" fill="#808080"/>
  <circle cx="10.6" cy="5.6" r="0.85" fill="#808080"/>
  <circle cx="7.4" cy="8.4" r="0.85" fill="#808080"/>
  <circle cx="10.6" cy="8.4" r="0.85" fill="#808080"/>
  <rect x="20.5" y="4" width="0.7" height="6" rx="0.35" fill="#808080" fill-opacity="0.6"/>
${pins.join('\n')}
</svg>
`;
}
