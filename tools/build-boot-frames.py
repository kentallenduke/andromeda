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
TRACK_ALPHA = .22
GAP = 2
PROGRESS_STEPS = 230
COMPLETE_FRAMES = 3
FADE_FRAMES = 12
LOOP_FRAMES = 60


def smoothstep(t):
    return t * t * (3 - 2 * t)


def bar_parts(parts):
    y, x = np.mgrid[:HEIGHT * SCALE, :WIDTH * SCALE] / SCALE + .5 / SCALE

    def pill(left, right):
        radius = min(RADIUS, (right - left) / 2)
        dx = np.maximum(np.maximum(left + radius - x, x - (right - radius)), 0)
        return dx * dx + (y - RADIUS) ** 2 <= radius ** 2

    track = pill(0, WIDTH)
    alpha = np.zeros_like(x)
    for left, right, opacity in parts:
        if right - left >= 2:
            alpha[pill(left, right) & track] = opacity
    alpha = Image.fromarray(np.rint(alpha * 255).astype(np.uint8))
    alpha = alpha.resize((WIDTH, HEIGHT), Image.Resampling.BOX)
    frame = Image.new('RGBA', (WIDTH, HEIGHT), (255, 255, 255, 255))
    frame.putalpha(alpha)
    return frame


def bar_frame(n):
    if not n:
        return bar_parts([(0, WIDTH, TRACK_ALPHA)])
    fill = 8 + n
    return bar_parts([(0, fill, 1), (fill + GAP, WIDTH, TRACK_ALPHA)])


def loop_frame(k):
    def ease(v):
        v = min(1, max(0, v))
        return 4 * v ** 3 if v < .5 else 1 - (2 - 2 * v) ** 3 / 2

    u = (k - 1) / LOOP_FRAMES
    b = round(WIDTH * ease(u / .7))
    a = round(WIDTH * ease((u - .3) / .7))
    if b - a < 2:
        return bar_frame(0)
    return bar_parts([(0, a - GAP, TRACK_ALPHA), (a, b, 1), (b + GAP, WIDTH, TRACK_ALPHA)])


def fade_frame(bar, black, ox, oy):
    bar_alpha = np.zeros((FADE_HEIGHT, FADE_WIDTH), dtype=np.float64)
    bar_alpha[oy:oy + HEIGHT, ox:ox + WIDTH] = np.asarray(bar)[..., 3] / 255
    alpha = 1 - (1 - black) * (1 - bar_alpha)
    # One un-premultiplied layer: the white bar under a black overlay.
    rgb = np.divide((1 - black) * bar_alpha, alpha, out=np.zeros_like(alpha), where=alpha > 0)
    rgba = np.dstack((rgb, rgb, rgb, alpha))
    return Image.fromarray(np.rint(rgba * 255).astype(np.uint8))


def remove_stale_frames(prefix, count, output=OUTPUT):
    for path in output.glob(f'{prefix}-*.png'):
        number = path.stem.removeprefix(f'{prefix}-')
        if count == 0 or (number.isdecimal() and int(number) > count):
            path.unlink()


def main():
    OUTPUT.mkdir(exist_ok=True)
    ox = int(.5 * 1280 - WIDTH / 2) - int(.5 * 1280 - FADE_WIDTH / 2)
    oy = int(.7 * 800 - HEIGHT / 2) - int(.7 * 800 - FADE_HEIGHT / 2)
    assert (ox, oy) == (5, 265)

    bars = [bar_frame(n) for n in range(PROGRESS_STEPS + 1)]
    track_alpha = round(TRACK_ALPHA * 255)
    assert bars[0].getchannel('A').getextrema()[1] <= track_alpha
    assert not np.any(np.asarray(bars[-1].getchannel('A')) == track_alpha)
    assert bars[100].getpixel((110, 0))[3] < bars[100].getpixel((110, 4))[3]
    for i, frame in enumerate(bars, 1):
        frame.save(OUTPUT / f'progress-{i:04d}.png', compress_level=9)

    startup_count = COMPLETE_FRAMES + FADE_FRAMES
    for i in range(1, startup_count + 1):
        black = smoothstep(max(0, i - COMPLETE_FRAMES) / FADE_FRAMES)
        frame = fade_frame(bars[-1], black, ox, oy)
        frame.save(OUTPUT / f'startup-animation-{i:04d}.png', compress_level=9)
    assert np.all(np.asarray(frame) == (0, 0, 0, 255))

    loop = OUTPUT / 'loop'
    loop.mkdir(exist_ok=True)
    frames = [loop_frame(k) for k in range(1, LOOP_FRAMES + 1)]
    assert frames[0].tobytes() == bars[0].tobytes()
    outside = np.asarray(bars[0].getchannel('A')) == 0
    assert all(not np.any(np.asarray(frame.getchannel('A'))[outside]) for frame in frames)
    for i, frame in enumerate(frames, 1):
        frame.save(loop / f'throbber-{i:04d}.png', compress_level=9)

    remove_stale_frames('throbber', LOOP_FRAMES, loop)
    remove_stale_frames('throbber', 0)
    remove_stale_frames('progress', len(bars))
    remove_stale_frames('startup-animation', startup_count)
    remove_stale_frames('shutdown-animation', 0)


if __name__ == '__main__':
    main()
