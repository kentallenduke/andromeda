#!/usr/bin/env python3
"""No Shell or D-Bus: python3 -B tools/motion/analyze-test.py."""
from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest

spec = importlib.util.spec_from_file_location('analyze', Path(__file__).with_name('analyze.py'))
analyze = importlib.util.module_from_spec(spec)
spec.loader.exec_module(analyze)


def frame(index, progress, gap=6944, warm=False, pending=False):
    return {'type': 'frame', 't': index * 6944, 'frame': index, 'gap_us': gap,
            'actors': {'sheet': {'progress': progress, 'warm': warm, 'pending': pending,
                                 'timelineCount': int(0 < progress < 1)},
                       'grid': {'allocations': 0, 'sourcePaints': int(warm),
                                'composites': 1, 'fbo': {'width': 1347, 'height': 1603}}}}


class DrawerReports(unittest.TestCase):
    def report(self, frames, hz=144, opening=True):
        result = io.StringIO()
        with redirect_stdout(result):
            analyze.drawer_summary({'ev': 'drawer.animate', 'opening': opening,
                                    'from': 0 if opening else 1}, frames, hz)
        return result.getvalue()

    def test_warming_is_separate_from_motion(self):
        frames = [frame(0, 0, gap=90000, warm=True, pending=True),
                  frame(1, .02), frame(2, .3), frame(3, .9), frame(4, 1)]
        report = self.report(frames)
        self.assertIn('HOLD(warm)=1', report)
        self.assertIn('first-step=0.020', report)
        self.assertIn('sourcePaints=0', report)
        self.assertIn('1347, 1603', report)
        self.assertIn('PASS', report)

    def test_late_frame_and_large_first_step_fail_independently(self):
        for frames in [[frame(0, .02), frame(1, .5, gap=10418), frame(2, 1)],
                       [frame(0, .2), frame(1, .7), frame(2, 1)]]:
            self.assertIn('FAIL', self.report(frames))

    def test_close_monotonicity_and_refresh_are_checked(self):
        frames = [frame(0, .99), frame(1, .8), frame(2, 0)]
        self.assertIn('PASS', self.report(frames, hz=120, opening=False))
        self.assertIn('FAIL', self.report([frame(0, .01), frame(1, .5), frame(2, .4), frame(3, 1)]))
        self.assertIn('FAIL', self.report(frames, hz=None, opening=False))

    def test_transition_includes_preparation_and_final_frame(self):
        rows = [{'type': 'event', 't': -1, 'ev': 'drawer.animate', 'opening': True},
                frame(0, 0, warm=True, pending=True), frame(1, .01), frame(2, 1), frame(3, 1)]
        spans = analyze.transitions(rows)
        self.assertEqual([f['frame'] for f in spans[0][2]], [0, 1, 2])

    def test_missing_drawer_progress_and_counters_are_reported(self):
        frames = [frame(0, .01), frame(1, .5), frame(2, 1)]
        frames[1]['actors'].pop('sheet')
        frames[1]['actors']['grid']['allocations'] = None
        frames[1]['gap_us'] = None
        report = self.report(frames)
        self.assertIn('missing progress=1/3 gaps-after-first=1/2', report)
        self.assertIn('allocations=0(missing=1/3)', report)
        self.assertIn('FAIL', report)


class MissingSamples(unittest.TestCase):
    def report(self, frames):
        rows = [{'type': 'header', 'refresh_hz': 144},
                {'type': 'event', 't': -1, 'ev': 'details._transition'}, *frames]
        path = SimpleNamespace(name='missing.jsonl', read_text=lambda: '\n'.join(map(json.dumps, rows)))
        args = SimpleNamespace(journal=False, shell_log=None, frames=False)
        result = io.StringIO()
        with redirect_stdout(result):
            analyze.report(path, args, [], [])
        return result.getvalue()

    def test_leading_internal_and_trailing_nulls_do_not_create_jumps_or_turns(self):
        frames = [frame(i, (i + 1) / 7) for i in range(7)]
        for row, height in zip(frames, [None, 100, 101, None, 80, 81, None]):
            row['actors']['sheet']['height'] = height
        frames[0]['gap_us'] = None
        report = self.report(frames)
        self.assertIn('height=100→81 jumps=0 turns=0 missing=3/7', report)
        self.assertIn('width=unavailable missing=7/7', report)
        self.assertIn('paint_us p95/max=unavailable; missing=7/7', report)
        self.assertIn('missing=1/7; late=0', report)

    def test_missing_actor_and_absent_property_count_as_missing(self):
        frames = [frame(i, (i + 1) / 4) for i in range(4)]
        for row in frames:
            row['actors']['scrim'] = {'height': 200}
        del frames[1]['actors']['scrim']
        del frames[2]['actors']['scrim']['height']
        self.assertIn('scrim: height=200→200 jumps=0 turns=0 missing=2/4', self.report(frames))

    def test_all_null_series_and_partial_timings(self):
        frames = [frame(0, .01), frame(1, 1)]
        for row in frames:
            row['actors']['sheet']['height'] = None
        frames[0]['layout_us'] = 32
        report = self.report(frames)
        self.assertIn('height=unavailable missing=2/2', report)
        self.assertIn('layout_us p95/max=32/32; missing=1/2', report)

    def test_missing_value_is_not_first_movement(self):
        before = {'actors': {'actor': {'width': None}}}
        after = {'actors': {'actor': {'width': 100}}}
        self.assertFalse(analyze.moving(before, after))


class SwipeReports(unittest.TestCase):
    def fixture(self):
        def event(name, t, **values):
            return {'type': 'event', 'ev': 'swipe.' + name, 't': t, **values}

        def painted(t, y, height, x=None, pending=False):
            actors = {'following_slot': {'y': y}, 'tray': {'height': height, 'pending': pending}}
            if x is not None:
                actors['card'] = {'width': 300, 'translation_x': x, 'opacity': 255,
                                  'paint_opacity': 255, 'background_alpha': 255, 'tracking': True}
                actors['card_content'] = {'opacity': round(255 * max(0, 1 - abs(x) / 180))}
            return {'type': 'frame', 't': t, 'actors': actors}

        rows = [painted(0, 200, 320, -100),
                event('release', 1000, translation_x=-100, y=200, height=320, slotHeight=15),
                painted(16000, 200, 320, -140), painted(32000, 200, 320, -200),
                event('fly-out-end', 46000, translation_x=-300, width=300),
                event('closed', 46500, translation_x=-300, width=300, timelineCount=0),
                painted(48000, 195, 315, pending=True),
                painted(64000, 190, 310, pending=True),
                painted(80000, 185, 305)]
        return rows

    def check_swipe(self, rows, expected, message=None):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(analyze.swipe_summary(rows, analyze.transitions(rows), 60), expected)
        if message:
            self.assertIn(message, output.getvalue())
        return output.getvalue()

    def test_full_width_close_and_synchronized_gap(self):
        self.check_swipe(self.fixture(), True, 'swipe checks: PASS')
        rows = self.fixture()
        rows[7]['t'] += 60_000
        rows[8]['t'] += 60_000
        self.check_swipe(rows, True, 'swipe cadence: WARN')

    def test_short_fly_out_late_close_and_transparent_surface_fail(self):
        rows = self.fixture()
        rows[4]['translation_x'] = rows[5]['translation_x'] = -299
        self.check_swipe(rows, False, 'fly-out must reach 300px')
        rows = self.fixture()
        for row in rows[5:]:
            row['t'] += 40_000
        self.check_swipe(rows, False, 'from the fly-out endpoint')
        rows = self.fixture()
        rows[2]['actors']['card']['background_alpha'] = 0
        self.check_swipe(rows, False, 'surface or content opacity')

    def test_delayed_gap_backwards_step_and_jump_fail(self):
        rows = self.fixture()
        for row in rows[6:]:
            row['t'] += 38_000
        self.check_swipe(rows, False, 'first movement took')
        rows = self.fixture()
        rows[7]['actors']['tray']['height'] = 316
        self.check_swipe(rows, False, 'backward steps')
        rows = self.fixture()
        for row, y, height in zip(rows[6:], [199, 198, 185], [319, 318, 305]):
            row['actors']['following_slot']['y'] = y
            row['actors']['tray']['height'] = height
        self.check_swipe(rows, False, '1 jumps')

    def test_reduced_motion_settles_on_the_first_painted_frame(self):
        rows = self.fixture()
        rows[1]['animated'] = False
        del rows[2:4]
        self.check_swipe(rows, False, 'first reduced-motion frame')
        del rows[-3:-1]
        self.check_swipe(rows, True)

    def test_following_slot_never_passes_final_y_and_settles_within_scaled_deadline(self):
        rows = self.fixture()
        rows[-2]['actors']['following_slot']['y'] = 184
        self.check_swipe(rows, False, 'passed its final y')
        rows = self.fixture()
        rows[-1]['t'] = rows[5]['t'] + 221_000
        self.check_swipe(rows, False, 'took 221.0ms to reach its final y')
        rows[1]['slowDownFactor'] = 2
        self.check_swipe(rows, True)

    def test_release_and_close_report_card_fade_and_tray_resize(self):
        def sample(index, y, height, x=None, content=None, pending=False, released=False):
            row = frame(index, 0)
            row['actors'] = {'following_slot': {'y': y}, 'tray': {'height': height, 'pending': pending}}
            if x is not None:
                row['actors']['card'] = {'translation_x': x, 'opacity': 255, 'tracking': released}
                row['actors']['card_content'] = {'opacity': content}
            return row

        rows = [sample(0, 200, 320, -100, 135),
                {'type': 'event', 't': 100, 'ev': 'swipe.release', 'translation_x': -100, 'releaseTime': 99},
                sample(1, 200, 320, -140, 87, released=True),
                sample(2, 200, 320, -240, 0, released=True),
                {'type': 'event', 't': 14_000, 'ev': 'swipe.closed', 'timelineCount': 0},
                sample(3, 199, 319, pending=True),
                sample(4, 144, 264)]
        release, close = analyze.transitions(rows)
        self.assertEqual([f['frame'] for f in release[2]], [1, 2])
        self.assertEqual([f['frame'] for f in close[2]], [3, 4])
        result = io.StringIO()
        recording = [{'type': 'header', 'refresh_hz': 144}, *rows]
        path = SimpleNamespace(name='swipe.jsonl', read_text=lambda: '\n'.join(map(json.dumps, recording)))
        args = SimpleNamespace(journal=False, shell_log=None, frames=False)
        with redirect_stdout(result):
            analyze.report(path, args, [], [])
        report = result.getvalue()
        for text in ('translation_x=-100→-240', 'card_content:', 'opacity=135→0', 'opacity=255→255',
                     'y=200→144', 'height=320→264'):
            self.assertIn(text, report)
        self.assertNotIn('REVERSE', report)


class ProbeReporting(unittest.TestCase):
    def test_analyzer_failure_still_prints_checks_and_cleans_up(self):
        # Exercise the runner's reporting/cleanup path without starting a Shell or D-Bus.
        runner = Path(__file__).parents[1] / 'probe' / 'runprobe.sh'
        source = runner.read_text()
        cleanup = source[source.index('stop_shell() {'):source.index('# Keep Shell caches')]
        reporting = source[source.index('ANALYSIS_STATUS=0\n'):]
        for status, trace in [(0, True), (7, True), (7, False)]:
            with self.subTest(status=status, trace=trace), tempfile.TemporaryDirectory(dir=runner.parent) as directory:
                root = Path(directory)
                out, home, runtime = [root / name for name in ('out', 'home', 'runtime')]
                here = root / 'tools' / 'probe'
                for path in (out, home, runtime, here, here.parent / 'motion'):
                    path.mkdir(parents=True)
                (here.parent / 'motion' / 'analyze.py').write_text(
                    f'import sys\nprint("analyzer diagnostic", file=sys.stderr)\nsys.exit({status})\n')
                # runprobe.sh filters stock log noise with this helper (probe fixes B); a no-op stub here.
                (here / 'check-shell-log.js').write_text('')
                reap = here.parent / 'reap-home.sh'
                reap.write_text('#!/bin/sh\necho reaped\n')
                reap.chmod(0o755)
                (out / 'log.txt').write_text('extension: state=1 error=\ndrawer: trace summary: PASS {"maxGap_us":7000}\nDONE\n')
                (out / 'shell.log').write_text('')
                if trace:
                    (out / 'sample.jsonl').write_text('{}\n')
                result = subprocess.run(['bash', '-c', 'set -e\nPID= keep_home=\n' + cleanup + reporting], text=True,
                    capture_output=True, env=dict(os.environ, OUT=str(out), HERE=str(here),
                                                  H=str(home), RT=str(runtime)))
                self.assertEqual(result.returncode == 0, status == 0 or not trace, result.stderr)
                self.assertIn('drawer: trace summary: PASS {"maxGap_us":7000}', result.stdout)
                self.assertIn('DONE', result.stdout)
                self.assertIn('reaped', result.stdout)
                self.assertFalse(home.exists())
                self.assertFalse(runtime.exists())
                if trace:
                    self.assertIn(f'motion analysis: {"PASS" if status == 0 else "ERROR exit=7"}', result.stdout)
                    self.assertIn('analyzer diagnostic', (out / 'motion-analysis.txt').read_text())


if __name__ == '__main__':
    unittest.main()
