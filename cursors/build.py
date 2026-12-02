#!/usr/bin/env python3
"""Builds the Andromeda OS cursor theme from the SVG masters in svg/.

usage: build.py [--accent '#RRGGBB'] [--sheet PNG] [--out DIR]

Every shape is one SVG on a 32-unit grid (hotspots and alias names in cursors.json). This renders each
master with librsvg at every size in SIZES, adds a soft shadow and packs the images into an Xcursor file,
the format mutter 51 loads (meta-cursor-xcursor.c through libXcursor). The two Orbit cursors (wait,
progress) turn their <g id="orbit"> once per ORBIT_MS in FRAMES frames. Output: ../dist/Andromeda/
(index.theme, cursor.theme, cursors/). Names the theme lacks fall back to Adwaita (Inherits=Adwaita).
--accent recolors the accent (#3F63C8 in the masters: Orbit, sparkle, badges).
--sheet writes a contact sheet of every shape for review.
--out sets the output directory.
"""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import struct

import cairo
import gi
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

gi.require_version('Rsvg', '2.0')
gi.require_foreign('cairo')
from gi.repository import Rsvg  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
# The folder name is the theme's id, and what GNOME Tweaks and Refine list (user request 2026-11-19).
THEME = 'Andromeda'
DIST = os.path.join(HERE, '..', 'dist', THEME)

# Nominal sizes: the five Accessibility cursor sizes (24 32 48 64 96) at scales 1, 1.667 and 2 (40, 53, 80, 107,
# 160 at 1.667; libXcursor picks the closest nominal size, so 53 and 107 come from 48/64 and 96/128).
SIZES = [24, 32, 40, 48, 64, 72, 80, 96, 128, 160, 192]
# Animated cursors stop at 96: 30 frames at 160-192 px would triple the theme's size for a size almost
# nobody uses (Largest at scale 2); a bigger request gets the 96 px frames, scaled by mutter.
ANIMATED_MAX = 96
FRAMES = 30
ORBIT_MS = 1200
GRID = 32
ACCENT = '#3F63C8'

# Shadow, in grid units: a soft drop shadow under the shape that lifts it off light backgrounds.
SHADOW_SIGMA = 1.5
SHADOW_DY = 1.75
SHADOW_ALPHA = 0.55
# The shadow fades to nothing over this many units at the canvas edge, so shapes that reach the edge
# (not-allowed's badge, move's arrows) don't show a hard line where the canvas cuts their shadow.
SHADOW_EDGE_FADE = 1.5

XCURSOR_MAGIC = 0x72756358  # "Xcur"
XCURSOR_IMAGE = 0xfffd0002


def render(svg, size):
    """Renders SVG text at size x size; returns a uint32 array of premultiplied ARGB."""
    handle = Rsvg.Handle.new_from_data(svg.encode())
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, size, size)
    cr = cairo.Context(surface)
    rect = Rsvg.Rectangle()
    rect.x, rect.y, rect.width, rect.height = 0, 0, size, size
    if not handle.render_document(cr, rect):
        raise RuntimeError('librsvg failed to render')
    surface.flush()
    assert surface.get_stride() == size * 4
    return np.frombuffer(surface.get_data(), dtype=np.uint32).reshape(size, size).copy()


def add_shadow(px, size):
    """Adds a blurred black shadow under the shape (premultiplied, so only alpha grows)."""
    unit = size / GRID
    alpha = ((px >> 24) & 255).astype(np.uint8)
    img = Image.fromarray(alpha, 'L')
    dy = max(1, round(SHADOW_DY * unit))
    shifted = Image.new('L', img.size, 0)
    shifted.paste(img, (0, dy))
    blurred = np.asarray(shifted.filter(ImageFilter.GaussianBlur(SHADOW_SIGMA * unit)), dtype=np.float64) / 255
    edge = np.minimum(np.arange(size), np.arange(size)[::-1]) + 0.5
    ramp = np.clip(edge / (SHADOW_EDGE_FADE * unit), 0, 1)
    blurred *= np.minimum.outer(ramp, ramp)
    a = alpha.astype(np.float64) / 255
    out_a = a + blurred * SHADOW_ALPHA * (1 - a)
    out = (np.clip(np.round(out_a * 255), 0, 255).astype(np.uint32) << 24) | (px & 0x00FFFFFF)
    return out


def frame_svg(svg, angle):
    """Turns the <g id="orbit"> of an animated master to angle degrees."""
    new, count = re.subn(r'(id="orbit" transform="rotate\()0( )', rf'\g<1>{angle:.3f}\g<2>', svg)
    if count != 1:
        raise ValueError('animated master needs exactly one <g id="orbit" transform="rotate(0 cx cy)">')
    return new


def images_for(svg, hotspot, animate):
    """Yields (size, xhot, yhot, delay_ms, pixels) for every size and frame."""
    frames = [frame_svg(svg, 360 * i / FRAMES) for i in range(FRAMES)] if animate else [svg]
    delay = round(ORBIT_MS / FRAMES) if animate else 0
    for size in SIZES:
        if animate and size > ANIMATED_MAX:
            continue
        unit = size / GRID
        xhot = min(size - 1, round(hotspot[0] * unit))
        yhot = min(size - 1, round(hotspot[1] * unit))
        for f in frames:
            yield size, xhot, yhot, delay, add_shadow(render(f, size), size)


def write_xcursor(path, images):
    """Writes an Xcursor file: header, table of contents, then one image chunk per entry."""
    images = list(images)
    header = 16
    toc = 12 * len(images)
    pos = header + toc
    out = [struct.pack('<IIII', XCURSOR_MAGIC, header, 0x10000, len(images))]
    chunks = []
    for size, xhot, yhot, delay, px in images:
        out.append(struct.pack('<III', XCURSOR_IMAGE, size, pos))
        h, w = px.shape
        chunk = struct.pack('<IIIIIIIII', 36, XCURSOR_IMAGE, size, 1, w, h, xhot, yhot, delay)
        chunk += px.astype('<u4').tobytes()
        chunks.append(chunk)
        pos += len(chunk)
    with open(path, 'wb') as f:
        f.write(b''.join(out + chunks))


def contact_sheet(masters, manifest, path):
    """One row per shape: 96 px on light and dark, and 24 px blown up 4x (nearest) to judge the pixels."""
    names = list(manifest)
    cell = 120
    w, h = 40 + 5 * cell + 200, 20 + len(names) * cell
    sheet = Image.new('RGB', (w, h), '#FBFBF6')
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype('/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf', 16)
    except OSError:
        font = ImageFont.load_default()
    backgrounds = ['#FFFFFF', '#1B1C18', '#8C5E5A']
    for row, name in enumerate(names):
        y = 10 + row * cell
        svg = masters[name]
        if manifest[name].get('animate'):
            svg = frame_svg(svg, 60)
        hx, hy = manifest[name]['hotspot']
        for col, bg in enumerate(backgrounds):
            x = 20 + col * cell
            draw.rectangle([x, y, x + cell - 10, y + cell - 10], fill=bg)
            px = add_shadow(render(svg, 96), 96)
            im = Image.frombuffer('RGBA', (96, 96), px.astype('<u4').tobytes(), 'raw', 'BGRa', 0, 1)
            sheet.paste(im, (x + 7, y + 7), im)
            if col == 0:
                cx, cy = x + 7 + hx * 3, y + 7 + hy * 3
                draw.ellipse([cx - 3, cy - 3, cx + 3, cy + 3], outline='#D93A3A', width=1)
        # 24 px, magnified 4x, on light and dark
        for col, bg in enumerate(['#FFFFFF', '#1B1C18']):
            x = 20 + (3 + col) * cell
            px = add_shadow(render(svg, 24), 24)
            im = Image.frombuffer('RGBA', (24, 24), px.astype('<u4').tobytes(), 'raw', 'BGRa', 0, 1)
            tile = Image.new('RGBA', (24, 24), bg)
            tile.alpha_composite(im)
            sheet.paste(tile.resize((96, 96), Image.NEAREST), (x + 7, y + 7))
        label = name + ('' if manifest[name].get('ship', True) else '  (not shipped)')
        draw.text((20 + 5 * cell, y + 45), label, fill='#1B1C18', font=font)
    sheet.save(path)


def clear_output(path):
    if path.is_symlink() or (path.exists() and not path.is_dir()):
        raise SystemExit(f'Cannot build cursor theme: output is not a directory: {path}')
    if not path.exists():
        return
    cursors = path / 'cursors'
    if any(path.iterdir()) and not (
            cursors.is_dir() and not cursors.is_symlink() and
            ((path / 'index.theme').is_file() or (path / 'cursor.theme').is_file())):
        raise SystemExit(f'Refusing to replace output directory {path}: it does not look like a cursor theme')
    shutil.rmtree(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--accent', default=ACCENT)
    parser.add_argument('--sheet')
    parser.add_argument('--out', type=Path, default=DIST)
    args = parser.parse_args()
    if not re.fullmatch(r'#[0-9A-Fa-f]{6}', args.accent):
        parser.error('--accent takes #RRGGBB')

    manifest = json.load(open(os.path.join(HERE, 'cursors.json')))['shapes']
    masters = {}
    for name in manifest:
        with open(os.path.join(HERE, 'svg', name + '.svg')) as f:
            masters[name] = f.read().replace(ACCENT, args.accent.upper())
    extra = {os.path.basename(p)[:-4] for p in os.listdir(os.path.join(HERE, 'svg')) if p.endswith('.svg')} - set(manifest)
    if extra:
        raise SystemExit(f'svg/ has masters missing from cursors.json: {", ".join(sorted(extra))}')

    clear_output(args.out)
    cursors = os.path.join(args.out, 'cursors')
    os.makedirs(cursors)
    shipped = 0
    for name, entry in manifest.items():
        if not entry.get('ship', True):
            continue
        write_xcursor(os.path.join(cursors, name),
                      images_for(masters[name], entry['hotspot'], entry.get('animate', False)))
        for alias in entry['aliases']:
            os.symlink(name, os.path.join(cursors, alias))
        shipped += 1
    theme = ('[Icon Theme]\nName=Andromeda\nComment=Andromeda OS cursors (Graphite): near-black with a white rim\n'
             'Inherits=Adwaita\n')
    for fname in ('index.theme', 'cursor.theme'):
        with open(os.path.join(args.out, fname), 'w') as f:
            f.write(theme)
    total = sum(os.path.getsize(os.path.join(cursors, n)) for n in os.listdir(cursors)
                if not os.path.islink(os.path.join(cursors, n)))
    print(f'built {os.path.normpath(args.out)}: {shipped} cursors, {len(os.listdir(cursors)) - shipped} aliases, '
          f'{total / 1e6:.1f} MB, sizes {SIZES[0]}-{SIZES[-1]}')

    if args.sheet:
        contact_sheet(masters, manifest, args.sheet)
        print(f'wrote {args.sheet}')


if __name__ == '__main__':
    main()
