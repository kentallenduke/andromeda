"""Check sweep boundaries with simulated lanes and no Shell or hardware runs."""

from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent / 'probe'))

import probe_lanes


class SweepCheckoutTest(unittest.TestCase):
    def test_changed_checkout_stops_at_each_boundary(self):
        for boundary in (*probe_lanes.LANES, 'hw'):
            for change in ('HEAD', 'reflog', 'dirty'):
                with self.subTest(boundary=boundary, change=change), TemporaryDirectory() as temp:
                    self.check_boundary(Path(temp), boundary, change)

    def check_boundary(self, root, boundary, change):
        output = {'rev-parse': 'original-sha', 'reflog': 'original-sha HEAD@{0}: commit\n', 'status': ''}
        git = Mock(side_effect=lambda cmd, *_: output[cmd])
        ran = []

        def finish(lane):
            ran.append(lane)
            if lane == boundary:
                if change == 'HEAD':
                    output['rev-parse'] = 'new-sha'
                elif change == 'reflog':
                    output['reflog'] = ('original-sha HEAD@{0}: checkout\nnew-sha HEAD@{1}: checkout\n'
                                        'original-sha HEAD@{2}: commit\n')
                else:
                    output['status'] = ' M metadata.json'

        def probe(lane, *_args, **_kwargs):
            finish(lane)
            return True, set(), set()

        coverage = root / 'coverage.json'
        coverage.write_text('{"areas": {}}')
        record = root / 'verdict'
        errors = StringIO()
        refresh = Mock()
        with (patch.dict(os.environ, ANDROMEDA_SWEEP_RECORD=str(record)),
              patch.multiple(probe_lanes, COVERAGE=coverage, REQUIRED_SWEEP_STEPS={}, run_sweep_probe=probe,
                             git=git,
                             probe_metadata=lambda: ({}, None, None), timings=lambda _: {'steps': {}},
                             run_process=lambda *_args, **_kwargs: finish('hw') or 0, refresh_times=refresh),
              redirect_stdout(StringIO()), redirect_stderr(errors)):
            self.assertEqual(probe_lanes.run_sweep(root, update_times=True, no_hw=False), 1)
        expected = [*probe_lanes.LANES, 'hw']
        self.assertEqual(ran, expected[:expected.index(boundary) + 1])
        self.assertIn('clean checkout' if change == 'dirty' else 'HEAD changed', errors.getvalue())
        git.assert_any_call('reflog', 'show', 'HEAD')
        self.assertFalse(record.exists())
        self.assertFalse((root / 'last-sweep-sha').exists())
        refresh.assert_not_called()


if __name__ == '__main__':
    unittest.main()
