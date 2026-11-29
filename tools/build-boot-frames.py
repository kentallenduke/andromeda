#!/usr/bin/env python3
"""Generate Andromeda's original Plymouth bar and fade frames (Pillow + numpy)."""

from pathlib import Path

import numpy as np
from PIL import Image


OUTPUT = Path(__file__).resolve().parent.parent / 'plymouth'
WIDTH, HEIGHT = 238, 9
FADE_WIDTH, FADE_HEIGHT = 248, 540
SCALE = 4
RADIUS = 4.5
BRIGHT_WIDTH = 88
GAP = 2
# Two-step always finishes its loop on frame 60 before the fade, so the loop starts where the
# bright pill is whole on the track on that frame and on all the frames baked into the fade.
LOOP_START = .40


def smoothstep(t):
    return t * t * (3 - 2 * t)


def bar_left(i):
    return -BRIGHT_WIDTH + (WIDTH + BRIGHT_WIDTH) * smoothstep((i / 60 + LOOP_START) % 1)


def bar_frame(i):
    y, x = np.mgrid[:HEIGHT * SCALE, :WIDTH * SCALE] / SCALE + .5 / SCALE

    def pill(left, width):
        dx = np.maximum(np.maximum(left + RADIUS - x, x - (left + width - RADIUS)), 0)
        return dx * dx + (y - RADIUS) ** 2 <= RADIUS ** 2

    track = pill(0, WIDTH)
    left = bar_left(i)
    alpha = np.where(track, .22, 0)
    alpha[(x >= left - GAP) & (x < left + BRIGHT_WIDTH + GAP)] = 0
    alpha[pill(left, BRIGHT_WIDTH) & track] = 1
    alpha = Image.fromarray(np.rint(alpha * 255).astype(np.uint8))
    alpha = alpha.resize((WIDTH, HEIGHT), Image.Resampling.BOX)
    frame = Image.new('RGBA', (WIDTH, HEIGHT), (255, 255, 255, 255))
    frame.putalpha(alpha)
    return frame


def main():
    OUTPUT.mkdir(exist_ok=True)
    bars = [bar_frame(i) for i in range(60)]
    for i, frame in enumerate(bars):
        frame.save(OUTPUT / f'throbber-{i + 1:04d}.png', compress_level=9)
    for i in [59, *range(15)]:
        assert 0 <= bar_left(i) <= WIDTH - BRIGHT_WIDTH

    ox = int(.5 * 1280 - WIDTH / 2) - int(.5 * 1280 - FADE_WIDTH / 2)
    oy = int(.7 * 800 - HEIGHT / 2) - int(.7 * 800 - FADE_HEIGHT / 2)
    assert (ox, oy) == (5, 265)
    for i in range(1, 16):
        # The bar keeps playing: both run at 30 fps and fade frame 1 follows bar frame 60.
        bar_alpha = np.zeros((FADE_HEIGHT, FADE_WIDTH), dtype=np.float64)
        bar_alpha[oy:oy + HEIGHT, ox:ox + WIDTH] = np.asarray(bars[i - 1])[..., 3] / 255
        black = smoothstep(i / 15)
        alpha = 1 - (1 - black) * (1 - bar_alpha)
        # One un-premultiplied layer: the white bar under a black overlay.
        rgb = np.divide((1 - black) * bar_alpha, alpha, out=np.zeros_like(alpha), where=alpha > 0)
        rgba = np.dstack((rgb, rgb, rgb, alpha))
        frame = Image.fromarray(np.rint(rgba * 255).astype(np.uint8))
        frame.save(OUTPUT / f'startup-animation-{i:04d}.png', compress_level=9)


if __name__ == '__main__':
    main()
