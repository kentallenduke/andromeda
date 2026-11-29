#!/usr/bin/env python3
"""Builds the README and GitHub artwork in docs/branding from the About page's galaxy.

Run from the repository root: python3 -I tools/branding/make.py
Text is converted to outlines (Adwaita Sans), so the SVGs look the same without the font.
"""
import colorsys
import json
import math
import subprocess
from pathlib import Path

import cairo
import gi

gi.require_version('Pango', '1.0')
gi.require_version('PangoCairo', '1.0')
gi.require_version('Rsvg', '2.0')
from gi.repository import Pango, PangoCairo, Rsvg  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'docs' / 'branding'
TILT = -28
SPACE = '#06070d'
ACCENT = (0x31 / 255, 0x86 / 255, 0xff / 255)
TITLE = '#f3f5fb'
TAGLINE = '#a3aecb'
FAINT = '#6f7a99'


def mix_white(color, amount):
    return tuple(c + (1 - c) * amount for c in color)


def hex_color(color):
    return '#' + ''.join(f'{round(c * 255):02x}' for c in color)


def second_tone(color):
    # Same 40 degree hue turn as prefsGalaxy.js rotateHue().
    h, l, s = colorsys.rgb_to_hls(*color)
    return colorsys.hls_to_rgb((h + 40 / 360) % 1, l, s)


def stars():
    output = subprocess.run(['gjs', '-m', str(ROOT / 'tools/branding/stars.js')],
                            check=True, capture_output=True, text=True).stdout
    return json.loads(output)


def galaxy(points, cx, cy, radius, size_scale, glow_id):
    """Returns SVG for one galaxy, drawn as prefsGalaxy.js _draw() does at rest."""
    core = hex_color(mix_white(ACCENT, 0.75))
    second = second_tone(ACCENT)
    parts = [
        f'<defs><radialGradient id="{glow_id}" cx="0" cy="0" r="{0.6 * radius:.2f}" '
        'gradientUnits="userSpaceOnUse">'
        f'<stop offset="0" stop-color="{core}" stop-opacity=".45"/>'
        f'<stop offset=".2" stop-color="{core}" stop-opacity=".25"/>'
        f'<stop offset=".5" stop-color="{core}" stop-opacity=".08"/>'
        f'<stop offset="1" stop-color="{core}" stop-opacity="0"/>'
        '</radialGradient></defs>',
        f'<g transform="translate({cx} {cy}) rotate({TILT}) scale(1 .55)">'
        f'<circle r="{0.6 * radius:.2f}" fill="url(#{glow_id})"/></g>',
    ]
    for star in points:
        white = 0.75 if star['core'] else 0.75 * max(0, 1 - star['radius'] / 0.5)
        color = hex_color(mix_white(second if star['secondTone'] else ACCENT, white))
        x = cx + star['x'] * radius
        y = cy + star['y'] * radius
        size = star['size'] * size_scale
        opacity = f'{star["alpha"]:.2f}'.lstrip('0')
        if star['size'] >= 1.5:
            parts.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{size / 2:.2f}" '
                         f'fill="{color}" fill-opacity="{opacity}"/>')
        else:
            parts.append(f'<rect x="{x - size / 2:.2f}" y="{y - size / 2:.2f}" width="{size:.2f}" '
                         f'height="{size:.2f}" fill="{color}" fill-opacity="{opacity}"/>')
    return ''.join(parts)


def text_path(text, weight, px, x, baseline, color, spacing=0.0):
    """Outlines text with Pango; x is the left edge, baseline the text baseline."""
    surface = cairo.RecordingSurface(cairo.CONTENT_COLOR_ALPHA, None)
    cr = cairo.Context(surface)
    options = cairo.FontOptions()
    options.set_hint_style(cairo.HINT_STYLE_NONE)
    options.set_hint_metrics(cairo.HINT_METRICS_OFF)
    context = PangoCairo.create_context(cr)
    PangoCairo.context_set_font_options(context, options)
    layout = Pango.Layout.new(context)
    description = Pango.FontDescription.from_string(f'Adwaita Sans {weight}')
    description.set_absolute_size(px * Pango.SCALE)
    layout.set_font_description(description)
    if spacing:
        attributes = Pango.AttrList()
        attributes.insert(Pango.attr_letter_spacing_new(round(spacing * px * Pango.SCALE)))
        layout.set_attributes(attributes)
    layout.set_text(text, -1)
    cr.move_to(x, baseline - layout.get_baseline() / Pango.SCALE)
    PangoCairo.layout_path(cr, layout)
    commands = []
    for kind, points in cr.copy_path():
        values = ' '.join(f'{value:.2f}' for value in points)
        commands.append({cairo.PATH_MOVE_TO: 'M', cairo.PATH_LINE_TO: 'L',
                         cairo.PATH_CURVE_TO: 'C', cairo.PATH_CLOSE_PATH: 'Z'}[kind] + values)
    return f'<path fill="{color}" d="{"".join(commands)}"/>'


def svg(width, height, body, label):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
            f'viewBox="0 0 {width} {height}" role="img" aria-label="{label}">'
            f'<title>{label}</title>{body}</svg>\n')


def card(width, height, corner):
    return f'<rect width="{width}" height="{height}" rx="{corner}" fill="{SPACE}"/>'


def main():
    data = stars()
    OUT.mkdir(parents=True, exist_ok=True)

    # The About page mark, 1:1: 96 px, 22 px corners, 220 stars.
    logo = card(96, 96, 22) + galaxy(data['still'], 48, 48, 0.46 * 96, 1, 'glow')
    (OUT / 'logo.svg').write_text(svg(96, 96, logo, 'Andromeda'))

    tagline = 'An Android-style desktop for GNOME'
    detail = 'with colors taken from your wallpaper'

    banner = (card(1280, 400, 28) + galaxy(data['full'], 250, 200, 0.46 * 470, 1.5, 'glow') +
              text_path('Andromeda', 'Semi-Bold', 104, 470, 205, TITLE, -0.01) +
              text_path(tagline, 'Regular', 34, 474, 265, TAGLINE) +
              text_path(detail, 'Regular', 34, 474, 310, TAGLINE))
    (OUT / 'banner.svg').write_text(svg(1280, 400, banner, f'Andromeda: {tagline}, {detail}'))

    social = (card(1280, 640, 0) + galaxy(data['full'], 320, 320, 0.46 * 600, 2, 'glow') +
              text_path('Andromeda', 'Semi-Bold', 112, 560, 300, TITLE, -0.01) +
              text_path(tagline, 'Regular', 36, 564, 368, TAGLINE) +
              text_path(detail, 'Regular', 36, 564, 416, TAGLINE) +
              text_path('GNOME Shell extension', 'Medium', 26, 564, 500, FAINT))
    social_svg = svg(1280, 640, social, f'Andromeda: {tagline}')
    (OUT / 'social-preview.svg').write_text(social_svg)

    handle = Rsvg.Handle.new_from_data(social_svg.encode())
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 1280, 640)
    viewport = Rsvg.Rectangle()
    viewport.x, viewport.y, viewport.width, viewport.height = 0, 0, 1280, 640
    handle.render_document(cairo.Context(surface), viewport)
    surface.write_to_png(str(OUT / 'social-preview.png'))


if __name__ == '__main__':
    main()
