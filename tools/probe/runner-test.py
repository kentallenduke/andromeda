"""Exercise dry-run planning and lane outcomes without starting GNOME Shell."""

from contextlib import redirect_stderr, redirect_stdout
from difflib import unified_diff
import fcntl
from io import StringIO
import json
import os
from pathlib import Path
import re
import signal
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parent))

import probe_lanes
import probe_plan
from probe_logs import results


class ProbeRunnerTest(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.out = Path(root.name)
        self.changed = []
        self.tracked = []
        self.untracked = []
        self.patches = {}
        self.failure = self.flake = self.incomplete = self.skipped = False
        self.flake_passes_alone = True
        self.missing_gdm_startup = False
        self.missing_overview_desk_exit = False
        self.hw_failure = False
        self.launches = []

    def git(self, *args, **_kwargs):
        if args[0] == 'merge-base':
            return 'base\n'
        if args[0] == 'rev-parse':
            return 'sha\n'
        if args[0] == 'reflog':
            return 'sha HEAD@{0}: commit\n'
        if args[0] == 'status':
            return ''
        if args[0] == 'ls-files':
            return '\0'.join(self.untracked if '--others' in args else self.tracked)
        if args[0] == 'ls-tree':
            return '\0'.join(probe_plan.probe_sources(None))
        if args[0] == 'show':
            return (probe_plan.ROOT / args[1].split(':', 1)[1]).read_text()
        if args[0] == 'diff' and '--name-only' in args:
            return '\0'.join(self.changed) if args[2] == 'base' else ''
        if args[0] == 'diff' and '-U0' in args:
            return self.patches.get(args[-1], '')
        self.fail(f'Unexpected git arguments {args}')

    def cli(self, *args):
        output = StringIO()
        with (patch.object(sys, 'argv', ['probe_lanes.py', *args]),
              patch.object(probe_plan, 'git', self.git),
              patch.object(probe_lanes, 'git', self.git),
              patch.object(probe_lanes, 'output_root', return_value=self.out),
              patch.object(probe_lanes, 'LOCK', self.out / 'heavy.lock'),
              patch.object(probe_lanes, 'wait_for_memory'),
              patch.object(probe_lanes, 'run_process', self.fake_process),
              patch.object(signal, 'signal'), redirect_stdout(output)):
            status = probe_lanes.main()
        return status, output.getvalue()

    def fake_process(self, command, *, env=None, **_kwargs):
        if command[0] == 'gjs':
            return 0  # The synthetic Shell log has no unallowlisted errors.
        path = command[1]
        if command[0] == probe_plan.ROOT / 'tools/hw-sweep.sh':
            self.assertEqual(path.name, 'hw')
            self.launches.append((path.name, env))
            return int(self.hw_failure)
        steps = env['PROBE_STEPS'].split(',') if env['PROBE_STEPS'] else []
        self.launches.append((path.name, env))
        if not steps:
            if path.name == 's1667':
                steps = ['notifications', 'phoneLink', 'widgets', 'shadeReveals']
            elif path.name == 'lt':
                steps = ['largeText', 'largeTextSurfaces', 'widgetLargeText', 'topBarLargeText', 'notifications', 'phoneLink', 'widgets']
        log = ['extension: state=1 error= mode=']
        status = 0
        for name in steps:
            if self.missing_gdm_startup and env['SESSION_MODE'] == 'gdm' and name == 'startupModules':
                log.append(f'{name}: SKIP')
                continue
            if self.missing_overview_desk_exit and name == 'overviewDeskExit':
                continue
            log.append(f'{name}: START')
            flaky = self.flake and name == 'shadeReveals' and ('-retry-' not in path.name or not self.flake_passes_alone)
            if (self.failure and name in {'phoneLink', 'phonePanelMotion'}) or flaky:
                log.append(f'{name}: synthetic regression: ERROR')
                status = 1
            elif self.skipped and name == 'largeTextSurfaces':
                log.append(f'{name}: SKIP text-scaling-factor=1')
            elif name != 'motion':
                log.append(f'{name}: assertion: PASS')
            log.append(f'{name}: END')
        if not self.incomplete or path.name != 's1667':
            log.append('DONE')
        if 'motion' in steps:
            log.append('motion analysis: PASS (motion-analysis.txt)')
        path.mkdir()
        (path / 'log.txt').write_text('\n'.join(log) + '\n')
        (path / 'shell.log').write_text(''.join(
            f'gnome-shell: 12:00:{index:02d}.000: probe: {line}\n'
            for index, line in enumerate(log) if line.endswith((': START', ': END'))))
        return status

    def test_docs_tools_and_preferences_need_no_probe(self):
        self.changed = ['AGENTS.md', 'docs/specs/a.txt', 'lib/README.md', 'prefsGalaxy.js', 'prefsShortcuts.js',
                        'tools/probe/select.sh', 'tools/motion/analyze.py', 'tools/coverage-test.js']
        self.untracked = ['tools/probe/fixtures/test.js', 'tools/probe/probe-ext/README.md',
                          'prefs/page.js', 'prefsPages.js', 'lib/shortcutCatalog.js']
        self.assertEqual(self.cli('select', 'base'), (0, 'no probe needed\n'))

    def test_fixture_and_driver_changes_select_the_affected_steps(self):
        for path, step in [('tools/probe/quick-insert-provider.js', 'quickInsert'),
                           ('tools/probe/glintActions.js', 'glintActions'),
                           ('tools/probe/probe-ext/appMenu.js', 'app-menu'),
                           ('lib/settingsIndex.js', 'settingsDrawer'),
                           ('features/appDrawer.js', 'settingsDrawer'),
                           ('prefs.js', 'settingsAppHandoff'),
                           ('settings/window.js', 'settingsAppHandoff'),
                           ('lib/prefsWindow.js', 'settingsAppHandoff'),
                           ('features/settingsApp.js', 'settingsAppHandoff'),
                           ('lib/textMatch.js', 'settingsAppHandoff')]:
            with self.subTest(path=path):
                self.changed = [path]
                self.assertIn(step, self.cli('select', 'base')[1].split('PROBE_STEPS=')[1].split()[0].split(','))

    def test_edit_in_area_module_selects_its_step(self):
        path = f'{probe_plan.PROBE_DIR}/steps/notifications.js'
        self.changed = [path]
        source = (probe_plan.ROOT / path).read_text().splitlines()
        line = next(i + 1 for i, value in enumerate(source, 1) if value.startswith('async function notificationsAtScale('))
        self.patches[path] = f'@@ -{line} +{line} @@\n-old line\n+new line\n'
        self.assertIn('PROBE_STEPS=notifications ', self.cli('select', 'base')[1])

    def test_edit_in_common_selects_steps_across_areas(self):
        path = f'{probe_plan.PROBE_DIR}/common.js'
        self.changed = [path]
        source = (probe_plan.ROOT / path).read_text().splitlines()
        line = next(i + 1 for i, value in enumerate(source, 1) if value.startswith('function checkDeskSheetSpacing('))
        self.patches[path] = f'@@ -{line} +{line} @@\n-old line\n+new line\n'
        status, output = self.cli('select', 'base', '--scales', 's1667')
        self.assertEqual(status, 0)
        self.assertIn('PROBE_STEPS=taskbarDeskPill,desk-switcher,deskLabel ', output)

    def test_helper_passed_as_callback_selects_its_step(self):
        path = f'{probe_plan.PROBE_DIR}/common.js'
        self.changed = [path]
        source = (probe_plan.ROOT / path).read_text().splitlines()
        line = next(i + 1 for i, value in enumerate(source, 1)
                    if value.startswith(('function checkKeyboardMenuFocus(', 'async function checkKeyboardMenuFocus(')))
        self.patches[path] = f'@@ -{line} +{line} @@\n-old line\n+new line\n'
        steps = self.cli('select', 'base', '--scales', 's1667')[1].split('PROBE_STEPS=')[1].split()[0].split(',')
        self.assertIn('qsStyleChain', steps)

    def test_edit_in_run_wrapper_selects_steps_that_use_it(self):
        path = probe_plan.PROBE
        self.changed = [path]
        source = (probe_plan.ROOT / path).read_text().splitlines()
        line = next(i + 1 for i, value in enumerate(source, 1) if value.startswith('    const checkedTaskbarStep = ')) + 1
        self.patches[path] = f'@@ -{line} +{line} @@\n-old line\n+new line\n'
        output = self.cli('select', 'base', '--scales', 's1667')[1]
        steps = {step for lane in output.split('PROBE_STEPS=')[1:] for step in lane.split()[0].split(',')}
        self.assertIn('taskbarWindowTitles', steps)
        self.assertNotIn('notifications', steps)

    def run_wrapper_edit_steps(self, declaration):
        path = probe_plan.PROBE
        self.changed = [path]
        source = (probe_plan.ROOT / path).read_text().splitlines()
        line = next(i + 1 for i, value in enumerate(source, 1) if value.startswith(declaration)) + 1
        self.patches[path] = f'@@ -{line} +{line} @@\n-old line\n+new line\n'
        output = self.cli('select', 'base', '--scales', 's1667')[1]
        return {step for lane in output.split('PROBE_STEPS=')[1:] for step in lane.split()[0].split(',')} | {
            step for line in output.splitlines() if 'deferred to sweep:' in line
            for step in line.split('deferred to sweep:')[1].replace(' ', '').split(',')}

    def test_edit_in_wrapper_reaches_steps_inside_its_callback(self):
        steps = self.run_wrapper_edit_steps('    const withTaskbarProbeScale = ')
        self.assertTrue({'taskbarWindowTitles', 'taskbarTooltip', 'taskbarDeskPill'} <= steps, steps)

    def test_array_method_is_not_a_run_wrapper_call(self):
        steps = self.run_wrapper_edit_steps('    const find = ')
        self.assertNotIn('firmware', ' '.join(steps).lower())

    def probe_edit_steps(self, modules, file, old, new):
        sources = {f'{probe_plan.PROBE_DIR}/{name}': source for name, source in modules.items()}
        path = f'{probe_plan.PROBE_DIR}/{file}'
        before = sources[path]
        self.assertIn(old, before)
        after = before.replace(old, new, 1)
        self.patches[path] = '\n'.join(unified_diff(before.splitlines(), after.splitlines(), n=0))
        with (patch.object(probe_plan, 'git', self.git),
              patch.object(probe_plan, 'probe_sources', return_value=list(sources)),
              patch.object(probe_plan, 'contents', side_effect=lambda name, rev:
                           after if name == path and rev != 'base' else sources[name])):
            changes = {path: [('base', 'HEAD', ['diff', '--no-renames', 'base', 'HEAD'])]}
            return probe_plan.diff_details(changes)[3]

    def test_edit_in_session_restore_private_until_selects_its_caller(self):
        path = f'{probe_plan.PROBE_DIR}/sessionRestore.js'
        source = (probe_plan.ROOT / path).read_text()
        line = source[:source.index('            timer = 0;')].count('\n') + 1
        self.changed = [path]
        self.patches[path] = f'@@ -{line} +{line} @@\n'
        with patch.object(probe_plan, 'git', self.git):
            self.assertEqual(probe_plan.diff_details(probe_plan.changed_files('base'))[3], {'sessionRestore'})
        status, output = self.cli('select', 'base')
        self.assertEqual(status, 0)
        self.assertIn('PROBE_STEPS=sessionExit,sessionExitLocked,sessionRestore ', output)

    def test_edit_in_one_of_two_private_helpers_selects_only_its_step(self):
        modules = {
            'extension.js': """
import {first as runFirst} from './steps/first.js';
import {second} from './steps/second.js';
import {third} from './steps/third.js';

async function run() {
    await step('first', () => runFirst());
    await step('second', () => second());
    await step('third', () => third());
}
""",
            'steps/first.js': """
function ready() {
    return true;
}

export function first() {
    return ready();
}
""",
            'steps/second.js': """
function ready() { return false; }

export function second() {
    return ready();
}
""",
            'steps/third.js': """
export function third() {
    function ready() {
        return true;
    }
    return ready();
}
""",
        }
        for name, old, new in [('first', 'true', 'false'), ('second', 'false', 'true')]:
            with self.subTest(name=name):
                self.assertEqual(self.probe_edit_steps(modules, f'steps/{name}.js', old, new), {name})

    def test_import_edit_selects_only_users_of_changed_bindings(self):
        modules = {
            'extension.js': """
import {addedUser, keptUser, reboundUser, removedUser, shadowedUser} from './steps/area.js';

async function run() {
    await step('rebound', () => reboundUser());
    await step('kept', () => keptUser());
    await step('removed', () => removedUser());
    await step('added', () => addedUser());
    await step('shadowed', () => shadowedUser());
}
""",
            'steps/area.js': """
import {
    // The step's setup and fixtures share this import.
    first as setup, stable, removed,
} from '../common.js';
import {prepare} from './preparation.js';

export function reboundUser() {
    return setup() + prepare();
}

export function keptUser() {
    return stable() + object.setup();
}

export function removedUser() {
    return consume(removed);
}

export function addedUser() {
    return consume(added);
}

export function shadowedUser() {
    const base = 1, setup = () => 2;
    return base + setup();
}
""",
            'common.js': """
export function first() { return 1; }
export function second() { return 2; }
export const stable = () => 0;
export const added = 1;
export const removed = 2;
""",
            'steps/preparation.js': 'export function prepare() { return 3; }\n',
            'steps/alternate.js': 'export function prepare() { return 4; }\n',
        }
        old = 'first as setup, stable, removed,'
        for new, expected in [
            ('second as setup, stable, removed,', {'rebound'}),
            ('first as setup, stable, added,', {'added', 'removed'}),
            ('stable, removed, first as setup,', set()),
        ]:
            with self.subTest(new=new):
                self.assertEqual(self.probe_edit_steps(modules, 'steps/area.js', old, new), expected)
        self.assertEqual(self.probe_edit_steps(modules, 'steps/area.js', './preparation.js', './alternate.js'),
                         {'rebound'})

    def test_common_declaration_edit_selects_direct_and_indirect_references(self):
        modules = {
            'extension.js': """
import {direct, indirect, unrelated} from './steps/area.js';

async function run() {
    await step('direct', () => direct());
    await step('indirect', () => indirect());
    await step('unrelated', () => unrelated());
}
""",
            'common.js': """
export const LIMIT = {
    value: 5,
};

export function helper() {
    return LIMIT.value;
}
""",
            'steps/area.js': """
import {LIMIT as bounds, helper as readLimit} from '../common.js';

const LIMIT = 10;

export function direct() {
    return `limit is ${bounds.value}`;
}

export function indirect() {
    return readLimit();
}

export function unrelated() {
    return LIMIT + other.bounds.value + 'bounds';
}
""",
        }
        self.assertEqual(self.probe_edit_steps(modules, 'common.js', 'value: 5', 'value: 6'),
                         {'direct', 'indirect'})

    def test_new_step_call_is_selected_without_a_coverage_entry(self):
        path = probe_plan.PROBE
        self.changed = [path]
        before = probe_plan.contents(path, None)
        call = "    await step('syntheticNewStep', () => {});\n"
        anchor = "    await step('startupModules',"
        after = before.replace(anchor, call + anchor, 1)
        self.assertNotEqual(before, after)
        line = after[:after.index(call)].count('\n') + 1
        self.patches[path] = f'@@ -{line - 1},0 +{line} @@\n+{call}'
        contents = probe_plan.contents
        with patch.object(probe_plan, 'contents', side_effect=lambda file, rev:
                          (before if rev == 'base' else after) if file == path else contents(file, rev)):
            status, output = self.cli('select', 'base', '--scales', 's1667')
        self.assertEqual(status, 0)
        self.assertIn('PROBE_STEPS=syntheticNewStep ', output)

    def test_taskbar_title_selection(self):
        self.tracked = ['features/taskbar.js']
        broad = 'PROBE_STEPS=startupModules,shadeReveals,qsEdit,overviewStateRace,taskbar,iconHoverGrow,overviewSnap PROBE_MODE= '
        titles = 'PROBE_STEPS=taskbarWindowTitles PROBE_MODE=taskbar-titles '
        plain = 'PROBE_STEPS=darkGlass,taskbarPosition,taskbarAlignment PROBE_MODE= '
        motion = 'PROBE_STEPS=taskbarWindowTitlesMotion PROBE_MODE=motion '
        source = (probe_plan.ROOT / 'stylesheet.css').read_text().splitlines()
        line = next(i for i, value in enumerate(source, 1) if value.startswith('.andromeda-taskbar-window-slot {'))
        self.patches['stylesheet.css'] = f'@@ -{line} +{line} @@\n-{source[line - 1]}\n+{source[line - 1]}\n'
        cases = [('features/taskbar.js', [broad, titles]),
                 ('lib/taskbarTitles.js', [broad, titles]),
                 ('metadata.json', [broad]),
                 ('stylesheet.css', [plain, motion, titles])]
        for path, expected in cases:
            with self.subTest(path=path):
                self.changed = [path]
                status, output = self.cli('select', 'base', '--scales', 's1667')
                self.assertEqual(status, 0)
                runs = [line[line.index('PROBE_STEPS='):].split('SESSION_MODE=')[0]
                        for line in output.splitlines() if 'PROBE_STEPS=' in line]
                self.assertEqual(runs, expected)

    def test_broad_plan_lists_own_steps_and_steps_option_runs_them(self):
        self.tracked = self.changed = ['features/taskbar.js']
        status, output = self.cli('select', 'base', '--scales', 's1667')
        self.assertEqual(status, 0)
        self.assertIn('(broad)', output)
        hint = next(line for line in output.splitlines() if line.startswith('Own steps not in this broad plan'))
        self.assertIn('taskbarPosition', hint.split(': ', 1)[1].split(','))

        status, output = self.cli('select', 'base', '--scales', 's1,s2', '--steps', 'taskbarPosition,taskbar')
        self.assertEqual(status, 0)
        runs = [line for line in output.splitlines() if 'PROBE_STEPS=' in line]
        self.assertEqual([line.split()[0] for line in runs], ['s1', 's2'], output)
        for line in runs:
            self.assertLessEqual({'taskbar', 'taskbarPosition'}, set(line.split('PROBE_STEPS=')[1].split()[0].split(',')))
        self.assertNotIn('deferred to sweep', output)
        self.assertNotIn('SWEEP DUE', output)

        with self.assertRaises(SystemExit) as error, redirect_stderr(StringIO()):
            self.cli('select', 'base', '--steps', 'noSuchStep')
        self.assertEqual(error.exception.code, 1)

        self.tracked = self.changed = []
        status, output = self.cli('select', 'base', '--steps', 'taskbarWindowTitlesMotion,launchFeedback,taskbarTooltip')
        self.assertEqual(status, 0)
        self.assertNotIn('no probe needed', output)
        self.assertEqual(len([line for line in output.splitlines() if 'PROBE_STEPS=' in line]), 3, output)
        status, output = self.cli('select', 'base', '--steps', 'largeTextSurfaces')
        self.assertTrue(output.splitlines()[1].startswith('lt '), output)
        with self.assertRaises(SystemExit), redirect_stderr(StringIO()):
            self.cli('select', 'base', '--steps', 'largeTextSurfaces', '--scales', 's1')

    def test_extension_changes_select_unlock_animation_in_broad_plan(self):
        source = (probe_plan.ROOT / probe_plan.PROBE).read_text().splitlines()
        line = next(i for i, value in enumerate(source, 1) if value == "    if (mode === 'lock-timing') {")
        self.patches[probe_plan.PROBE] = f'@@ -{line} +{line} @@\n'
        for paths in (['extension.js'], ['extension.js', probe_plan.PROBE]):
            with self.subTest(paths=paths):
                self.changed = paths
                status, output = self.cli('select', 'base', '--scales', 's1667,s2,lt')
                self.assertEqual(status, 0)
                self.assertIn('(broad)', output)
                runs = [line for line in output.splitlines() if 'PROBE_STEPS=' in line and 'unlockAnimation' in line]
                self.assertEqual(len(runs), 1, output)
                self.assertTrue(runs[0].startswith('s1667 '), output)
                self.assertIn('PROBE_STEPS=unlockAnimation PROBE_MODE=unlock-animation SESSION_MODE=user', runs[0])

    def test_taskbar_title_helper_variant_does_not_route_probe_modes(self):
        path = f'{probe_plan.PROBE_DIR}/steps/taskbar-titles.js'
        source = (probe_plan.ROOT / path).read_text()
        signature = "async function taskbarWindowTitles(ext, check, variant = 'shots')"
        body = re.search(rf'^{re.escape(signature)} {{\n.*?^}}', source, re.M | re.S)[0]
        before = source.replace(body, body.replace('variant', 'mode'))
        first = next(i for i, line in enumerate(before.splitlines(), 1) if line == signature.replace('variant', 'mode') + ' {')
        count = len(body.splitlines())
        self.changed = [path]
        self.patches[path] = f'@@ -{first},{count} +{first},{count} @@\n'
        contents = probe_plan.contents
        with patch.object(probe_plan, 'contents', side_effect=lambda file, revision:
                          before if file == path and revision == 'base' else contents(file, revision)):
            status, output = self.cli('select', 'base', '--scales', 's1')
        self.assertEqual(status, 0)
        self.assertIn('PROBE_STEPS=taskbarWindowTitlesMotion PROBE_MODE=motion ', output)
        self.assertIn('PROBE_STEPS=taskbarWindowTitles PROBE_MODE=taskbar-titles ', output)
        self.assertNotIn('PROBE_MODE=shots ', output)

    def test_mode_guard_edits_select_the_modes_from_both_sides(self):
        self.changed = [probe_plan.PROBE]
        source = (probe_plan.ROOT / probe_plan.PROBE).read_text()
        contents = probe_plan.contents
        screen_capture = "    if (mode === 'screen-capture') {\n"
        cases = [
            ('', "    if (mode === 'phone-link') {\n", "    if (\n        mode === 'phone-link-legacy'\n    ) {\n",
             ['PROBE_STEPS=phoneLink PROBE_MODE=phone-link ',
              'PROBE_STEPS=phoneLink PROBE_MODE=phone-link-legacy ']),
            (screen_capture, '', '        await wait(10);\n',
             ['PROBE_STEPS=screenCapture PROBE_MODE=screen-capture ']),
            (screen_capture, '        await featureReady(ext);\n', '',
             ['PROBE_STEPS=screenCapture PROBE_MODE=screen-capture ']),
            ('', '        await appsProbe();\n', '        await appsProbe(ext);\n',
             ['PROBE_STEPS= PROBE_MODE=apps ']),
        ]
        for anchor, current, previous, expected in cases:
            with self.subTest(expected=expected):
                prefix, match, suffix = source.partition(anchor + current)
                self.assertTrue(match)
                before = prefix + anchor + previous + suffix
                # Keep the hunk on the intended edit even when nearby modes repeat the same lines.
                line = prefix.count('\n') + anchor.count('\n') + 1
                old_count = previous.count('\n')
                new_count = current.count('\n')
                old_start = line if old_count else line - 1
                new_start = line if new_count else line - 1
                self.patches[probe_plan.PROBE] = f'@@ -{old_start},{old_count} +{new_start},{new_count} @@\n'
                with patch.object(probe_plan, 'contents', side_effect=lambda path, rev:
                                  before if path == probe_plan.PROBE and rev == 'base' else contents(path, rev)):
                    status, output = self.cli('select', 'base')
                self.assertEqual(status, 0)
                runs = [line[line.index('PROBE_STEPS='):].split('SESSION_MODE=')[0]
                        for line in output.splitlines() if 'PROBE_STEPS=' in line]
                self.assertEqual(runs, expected)

    def test_dictation_dispatch_edits_select_normal_lanes(self):
        source = (probe_plan.ROOT / probe_plan.PROBE).read_text().splitlines()
        line = next(i for i, text in enumerate(source, 1) if "name.startsWith('dictation')" in text)
        self.changed = [probe_plan.PROBE]
        self.patches[probe_plan.PROBE] = f'@@ -{line} +{line} @@\n-old guard\n+new guard\n'

        status, output = self.cli('select', 'base', '--scales', 's1,s1667,s2,lt')
        self.assertEqual(status, 0, output)
        self.assertNotIn('deferred to sweep', output)
        expected = {'dictationHold', 'dictationEscape', 'dictationTap', 'dictationNoIm',
                    'dictationDropIn', 'dictationDropInClick', 'dictationDropInOutside'}
        runs = [text.split() for text in output.splitlines() if 'PROBE_STEPS=' in text]
        self.assertEqual([run[0] for run in runs], ['s1', 's1667', 's2', 'lt'], output)
        for run in runs:
            steps = next(field for field in run if field.startswith('PROBE_STEPS=')).split('=', 1)[1]
            self.assertEqual(set(steps.split(',')), expected)
            self.assertIn('PROBE_MODE=', run)

    def test_text_only_steps_and_text_edits(self):
        cases = [('tools/probe/largeTextSurfaces.js', 'largeTextSurfaces'),
                 ('tools/probe/widgetsLocal.js', 'widgetLargeText'), ('features/wifiDialog.js', 'largeText')]
        for path, step in cases:
            with self.subTest(step=step):
                self.changed = [path]
                self.assertTrue(any(line.startswith('lt ') for line in self.cli('select', 'base')[1].splitlines()))
                _, output = self.cli('select', 'base', '--scales', 's1,s1667,s2,lt')
                lanes = [line.split()[0] for line in output.splitlines() if 'PROBE_STEPS=' in line and
                         step in line.split('PROBE_STEPS=')[1].split()[0].split(',')]
                self.assertEqual(lanes, ['lt'])
        self.changed = ['features/quickSettings.js']
        for edit in ['// Bold Text', 'this._saveOriginals();', 'font-weight: 600']:
            with self.subTest(edit=edit):
                self.patches[self.changed[0]] = f'@@ -1,0 +1 @@\n+{edit}\n'
                self.assertIn('PROBE_TEXT_SCALE=1.25', self.cli('select', 'base')[1])

    def test_fixed_monitor_scale_allows_both_text_scales(self):
        cases = [('features/notifications.js', 'notifications'), ('addons/phone-link/panel.js', 'phoneLink'),
                 ('addons/phone-link/panel.js', 'phonePanelMotion'), ('addons/desktop/widgetPicker.js', 'widgets'),
                 ('addons/login-screen/loginScreen.js', 'gdm')]
        for path, step in cases:
            for scales, expected in [('s1,s2', []), ('s1667,lt', ['s1667', 'lt'])]:
                with self.subTest(step=step, scales=scales):
                    self.changed = [path]
                    _, output = self.cli('select', 'base', '--scales', scales)
                    lanes = [line.split()[0] for line in output.splitlines() if 'PROBE_STEPS=' in line and
                             step in line.split('PROBE_STEPS=')[1].split()[0].split(',')]
                    self.assertEqual(lanes, expected)

    def test_greeter_imports_select_startup_in_gdm(self):
        self.tracked = ['features/quickSettings.js', 'features/qsQuickNote.js', 'lib/widgetDefinitions.js']
        for path in ('extension.js', 'features/qsQuickNote.js', 'lib/widgetDefinitions.js',
                     'lib/widgets/declarativeModel.js', 'lib/desktopStartup.js'):
            with self.subTest(path=path):
                self.changed = [path]
                status, output = self.cli('select', 'base')
                self.assertEqual(status, 0)
                gdm = [line for line in output.splitlines() if 'SESSION_MODE=gdm' in line]
                self.assertEqual(len(gdm), 1, output)
                self.assertIn('PROBE_STEPS=startupModules PROBE_MODE= SESSION_MODE=gdm', gdm[0])
                if path in ('extension.js', 'lib/widgetDefinitions.js'):
                    self.assertTrue(any('PROBE_STEPS=startupModules' in line and 'SESSION_MODE=user' in line
                                        for line in output.splitlines()), output)

        self.changed = ['lib/widgetDefinitions.js']
        status, output = self.cli('select', 'base', '--scales', 's2,lt')
        self.assertEqual(status, 0)
        gdm = [line for line in output.splitlines() if 'SESSION_MODE=gdm' in line]
        self.assertEqual(len(gdm), 1, output)
        self.assertTrue(gdm[0].startswith('s2 '), output)
        self.assertIn('PROBE_STEPS=startupModules ', gdm[0])

    def test_renamed_greeter_step_releases_user_step(self):
        self.changed = [probe_plan.PROBE]
        source = (probe_plan.ROOT / probe_plan.PROBE).read_text()
        call = "await step('topbarEdgesGdm'"
        before = source.replace(call, "await step('topbarEdges'")
        line = next(i for i, text in enumerate(source.splitlines(), 1) if call in text)
        self.patches[probe_plan.PROBE] = f'@@ -{line} +{line} @@\n'
        contents = probe_plan.contents
        with patch.object(probe_plan, 'contents', side_effect=lambda path, rev:
                          before if path == probe_plan.PROBE and rev == 'base' else contents(path, rev)):
            status, output = self.cli('select', 'base', '--scales', 's2')
        self.assertEqual(status, 0, output)
        for name, session in [('topbarEdges', 'user'), ('topbarEdgesGdm', 'gdm')]:
            sessions = [line.split('SESSION_MODE=')[1] for line in output.splitlines()
                        if 'PROBE_STEPS=' in line and name in line.split('PROBE_STEPS=')[1].split()[0].split(',')]
            self.assertEqual(sessions, [session], output)

    def test_user_only_changes_need_no_greeter_run(self):
        for path in ('addons/clipboard/clipboard.js', 'features/media.js', 'lib/taskbarTitles.js'):
            with self.subTest(path=path):
                self.changed = [path]
                status, output = self.cli('select', 'base')
                self.assertEqual(status, 0)
                self.assertNotIn('SESSION_MODE=gdm', output)

    def test_scale_one_greeter_keeps_sheet_and_card_in_separate_runs(self):
        self.changed = ['lib/greeterScene.js']
        status, output = self.cli('select', 'base', '--scales', 's1')
        self.assertEqual(status, 0)
        runs = [dict(field.split('=', 1) for field in line.split() if '=' in field)
                for line in output.splitlines() if 'SESSION_MODE=gdm' in line]
        sheet = next(run for run in runs if run['PROBE_MODE'] == '')
        card = next(run for run in runs if run['PROBE_MODE'] == 'gdm-card')
        self.assertEqual(sheet['MONITOR'], '1366x768')
        self.assertIn('loginBouncerSheet', sheet['PROBE_STEPS'].split(','))
        self.assertIn('loginGridRev34', sheet['PROBE_STEPS'].split(','))
        self.assertIn('greeterUserScenes', sheet['PROBE_STEPS'].split(','))
        self.assertEqual(sheet['PROBE_STEPS'].split(',')[0], 'startupModules')
        self.assertEqual((card['MONITOR'], card['PROBE_STEPS']), ('2560x1600', 'startupModules,greeterUserScenesCard'))

    def test_greeter_card_fixture_fits_at_each_scale(self):
        for lane in ('s1', 's1667', 's2', 'lt'):
            env = probe_lanes.environment(lane, 'gdm-card', ['greeterUserScenesCard'])
            width, height = map(int, env['MONITOR'].split('x'))
            scale = float(env['PROBE_SCALE'])
            self.assertGreaterEqual(width / scale, 1600)
            self.assertGreaterEqual(height / scale, 900)

    def test_quarter_work_area_has_its_own_two_monitor_run(self):
        self.changed = ['lib/windowResize.js']
        status, output = self.cli('select', 'base', '--scales', 's1,s1667,s2,lt')
        self.assertEqual(status, 0, output)
        for lane in probe_plan.LANES:
            with self.subTest(lane=lane):
                runs = [dict(field.split('=', 1) for field in line.split() if '=' in field)
                        for line in output.splitlines() if line.startswith(f'{lane} ') and 'PROBE_STEPS=' in line]
                quarter, = [run for run in runs if 'quarterWorkArea' in run['PROBE_STEPS'].split(',')]
                self.assertEqual(quarter['PROBE_STEPS'], 'quarterWorkArea')
                self.assertEqual(quarter['MONITOR2'], '1920x1080')
                normal, = [run for run in runs if 'windowTilingKeyboard' in run['PROBE_STEPS'].split(',')]
                self.assertNotIn('MONITOR2', normal)

    def test_only_text_scale_steps_without_checks_are_skipped(self):
        log = self.out / 'log.txt'
        log.write_text('extension: state=1 error=\nlargeTextSurfaces: START\nlargeTextSurfaces: SKIP text-scaling-factor=1\n'
                       'largeTextSurfaces: END\nwidgetLargeText: START\nscale: configured scale: PASS\nwidgetLargeText: END\n'
                       'notifications: START\ncreate plain: START\nnotifications: geometry PASS\ncreate plain: END\n'
                       'notifications: END\nDONE\n')
        self.assertEqual(results(log, {'largeTextSurfaces', 'widgetLargeText', 'largeText'}),
                         (True, set(), {'largeTextSurfaces', 'widgetLargeText', 'largeText'}))
        log.write_text('extension: state=1 error=\nshadeReveals: START\nDONE\n')
        self.assertEqual(results(log, ()), (False, {'shadeReveals'}, set()))
        self.changed = ['addons/conveniences/boldText.js']
        self.skipped = True
        status, output = self.cli('select', 'base', '--run')
        self.assertEqual(status, 1)
        self.assertIn('SKIPPED lt — largeTextSurfaces', output)

    def test_check_status_ignores_label_and_payload_tokens(self):
        log = self.out / 'log.txt'
        cases = [
            ('desktop-drag-out: no JS ERROR or CRITICAL in shell log slice PASS '
             '{"offset":23835,"bytes":131481,"errors":[]}', set()),
            ('x: some ERROR label FAIL {"note":"PASS"}', {'desktopDragOut'}),
            ('label: PASS {"e":"ERROR"}', set()),
            ('x: some ERROR label PASS ["detail: FAIL followed by ERROR in the payload"]', set()),
            ('x: some ERROR label PASS', set()),
        ]
        for line, failed in cases:
            with self.subTest(line=line):
                log.write_text(f'extension: state=1 error=\ndesktopDragOut: START\n{line}\n'
                               'desktopDragOut: END\nDONE\n')
                self.assertEqual(results(log, {'desktopDragOut'}), (True, failed, set()))

    def test_overview_performance_targets_are_measurements(self):
        log = self.out / 'log.txt'
        prefix = ('extension: state=1 error= mode=overview-perf\noverviewPerf: START\n'
                  'perf: open 0 motion gaps <= 2x median: max=94.2ms median=16.6ms target=missed\n'
                  'perf: open 0 desks sync work < 15ms: 16.0ms (outermost desks methods) target=missed\n')
        suffix = 'overviewPerf: END\nDONE\n'
        for status, failed in [('PASS', set()), ('ERROR', {'overviewPerf'})]:
            log.write_text(prefix + f'perf: open 0 opacity and monitor geometry computed at most once per frame: {status}\n' + suffix)
            self.assertEqual(results(log, {'overviewPerf'}), (True, failed, set()))

    def perf_report(self, path, *args):
        report = probe_lanes.HERE.parent / 'perf' / 'probe_report.py'
        return subprocess.run([sys.executable, '-B', report, path, *args],
                              check=True, capture_output=True, text=True).stdout

    def write_perf_run(self, path, interactions, frames, dispatches=(), log=''):
        path.mkdir(exist_ok=True)
        (path / 'interactions.json').write_text(json.dumps(interactions))
        (path / 'frames.json').write_text(json.dumps(frames))
        (path / 'log.txt').write_text(log)
        header = struct.pack('<I', 0xFDCA975E).ljust(256, b'\0')
        mark = struct.Struct('<HhiqI4xq24s40s')
        marks = b''.join(mark.pack(mark.size, 0, 1, time_us * 1000, 10, duration_us * 1000,
                                  b'Compositor', b'Clutter::FrameClock::dispatch()')
                         for time_us, duration_us in dispatches)
        (path / 'gjs.syscap').write_bytes(header)
        (path / 'mutter.syscap').write_bytes(header + marks)

    def perf_rows(self, report):
        rows = {}
        for line in report.splitlines():
            if line.startswith('alt-tab '):
                scenario, sub, *values = re.split(r' {2,}', line)
                rows[scenario, sub] = tuple(values)
        return rows

    def test_first_use_report_groups_delay_and_uses_only_rep_zero(self):
        paths = []
        for name, delay, total in [('stock-qs-1', 2000, 10), ('stock-qs-2', 2000, 14), ('stock-qs-3', 30000, 20)]:
            path = self.out / name
            paths.append(path)
            start = 100_000
            paint = start + total * 1000
            event = dict(scenario='quick-settings', sub='open', rep=0, t0_us=start, paint_us=paint,
                         requested_delay_ms=delay, delay_ms=delay + 2, unstyled=total, style_changed=7)
            self.write_perf_run(path, [event, dict(event, rep=1, unstyled=999)],
                                [dict(t_us=paint, frame_start_us=paint - 4000)],
                                log='warmup: quick-settings-styles done 600\n')
            if name != 'stock-qs-2':
                mark = struct.Struct('<HhiqI4xq24s40s')
                with (path / 'mutter.syscap').open('ab') as capture:
                    for offset, duration, label in [
                        (0, 3000, b'Meta::Display::handle_event()'),
                        (1000, 1000, b'Clutter::Stage::process_event()'),
                    ]:
                        capture.write(mark.pack(mark.size, 0, 1, (start + offset) * 1000, 10, duration * 1000,
                                                b'Compositor', label))

        report = self.perf_report('--first', *paths)
        self.assertIn('stock-qs quick-settings 2000 ms open (n=2)   actual delay 2002.00', report)
        self.assertIn('total 12.00 [10.00, 14.00]   input handler 3.00 [3.00, 3.00] (1/2 recorded)', report)
        self.assertIn('frame 4.00 [4.00, 4.00]   unstyled 12.0 [10.0, 14.0]   style-changed 7.0 [7.0, 7.0]', report)
        self.assertIn('stock-qs quick-settings 30000 ms open (n=1)', report)
        self.assertIn('quick-settings-styles   done 600.00 [600.00, 600.00] ms', report)

    def test_first_use_reports_drawer_prep_and_visible_paint(self):
        path = self.out / 'search-1'
        event = dict(scenario='search', sub='open', rep=0, t0_us=2_000_000, paint_us=2_080_000,
                     requested_delay_ms=2000, delay_ms=2000, opened_ms=2080, prep_ms=20)
        self.write_perf_run(path, [event], [dict(t_us=2_080_000, frame_start_us=2_070_000)])
        report = self.perf_report('--first', path)
        self.assertIn('drawer visible 2080.00 [2080.00, 2080.00]', report)
        self.assertIn('total 80.00 [80.00, 80.00]', report)
        self.assertIn('prep 20.00 [20.00, 20.00]', report)

    def test_first_use_reports_search_echo_and_results_paint(self):
        path = self.out / 'search-1'
        event = dict(scenario='search', sub='key:1', rep=0, t0_us=2_700_000, paint_us=2_780_000,
                     requested_delay_ms=2000, delay_ms=2700, echo_ms=20)
        self.write_perf_run(path, [event], [dict(t_us=2_780_000, frame_start_us=2_770_000)])
        report = self.perf_report('--first', path)
        self.assertIn('total 80.00 [80.00, 80.00]', report)
        self.assertIn('echo 20.00 [20.00, 20.00]', report)

    def test_first_use_deadline_allows_at_most_250_ms_lateness(self):
        source = (probe_lanes.HERE / 'probe-ext/interactionPerf.js').read_text()
        check = source[source.index('function checkFirstDeadline('):source.index('\nfunction drawerSurfaceVisible(')]
        script = check + '''
const deadline = 3_000_000;
for (const late of [-1000, 0, 249_999, 250_000])
    checkFirstDeadline(deadline + late, deadline);
let rejected = false;
try {
    checkFirstDeadline(deadline + 250_001, deadline);
} catch (error) {
    if (!error.message.includes('250.001 ms after its deadline'))
        throw error;
    rejected = true;
}
if (!rejected)
    throw new Error('A late first action was accepted');
'''
        result = subprocess.run(['gjs', '-c', script], capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_probe_report_uses_a_common_frame_cost_per_row(self):
        left, right = self.out / 'left', self.out / 'right'
        interactions, left_frames, right_frames = [], [], []
        left_marks, right_marks = [], []

        for rep, start in enumerate((10_000, 100_000)):
            for sub, offset, span in [(None, 0, 40_000), ('press', 0, 20_000), ('release', 20_000, 20_000)]:
                interactions.append(dict(scenario='alt-tab', rep=rep, sub=sub, t0_us=start + offset,
                                         t1_us=start + offset + span))
            for offset, update_us in [(1_000, 12_000), (21_000, 4_000)]:
                left_frames.append(dict(t_us=start + offset + 500, stage_update_us=update_us))
                right_frames.append(dict(t_us=start + offset + 500, stage_update_us=4_000))
                left_marks.append((start + offset, 4_000))
            right_marks.append((start + 21_000, 12_000))

        self.write_perf_run(left, interactions, left_frames, left_marks)
        zero = '0.00 / 0.00'
        for stock_has_dispatch in (False, True):
            with self.subTest(stock_has_dispatch=stock_has_dispatch):
                self.write_perf_run(right, interactions, right_frames, right_marks if stock_has_dispatch else ())
                compared = self.perf_report(left, '--compare', right)
                rows = {sub: (source, a, b, delta)
                        for (_, sub), (source, _, _, _, a, b, delta) in self.perf_rows(compared).items()}
                self.assertEqual(rows['press'], ('stage-update', '100.00 / 100.00', zero, '+100.00 / +100.00'))
                if stock_has_dispatch:
                    expected = ('dispatch', zero, '100.00 / 100.00', '-100.00 / -100.00')
                    self.assertEqual(rows['(scenario)'], expected)
                    self.assertEqual(rows['release'], expected)
                else:
                    self.assertEqual(rows['(scenario)'], ('stage-update', '50.00 / 50.00', zero, '+50.00 / +50.00'))
                    self.assertEqual(rows['release'], ('stage-update', zero, zero, '+0.00 / +0.00'))

    def test_probe_report_with_only_close_subevent(self):
        run = self.out / 'close'
        name = 'overview-close-idle'
        events = [dict(scenario=name, rep=rep, sub=sub, t0_us=start, t1_us=start + 40_000)
                  for rep, start in enumerate((10_000, 100_000)) for sub in (None, 'close')]
        frames = [dict(t_us=13_000, stage_update_us=4_000), dict(t_us=105_000, stage_update_us=4_000)]
        self.write_perf_run(run, events, frames)
        report = self.perf_report(run)
        self.assertIn('Input→paint by sub-event (ms): close 3.00/5.00\n', report)
        comparison = self.perf_report(run, '--compare', run)
        rows = [re.split(r' {2,}', line)[:2] for line in comparison.splitlines() if line.startswith(name)]
        self.assertEqual(rows, [[name, '(scenario)'], [name, 'close']])

    def test_probe_report_matches_warm_reps_and_chooses_each_frame_cost(self):
        left, right = self.out / 'left', self.out / 'right'
        events = [dict(scenario='alt-tab', rep=rep, sub=sub, t0_us=start, t1_us=start + 40_000)
                  for rep, start in enumerate((10_000, 100_000, 200_000, 300_000)) for sub in (None, 'press')]
        left_frames = [dict(t_us=11_000, stage_update_us=12_000), dict(t_us=102_000, stage_update_us=12_000),
                       dict(t_us=204_000, stage_update_us=4_000), dict(t_us=309_000, stage_update_us=12_000)]
        right_frames = [dict(t_us=13_000, stage_update_us=4_000), dict(t_us=105_000, stage_update_us=4_000),
                        dict(t_us=207_000, stage_update_us=4_000)]
        for cold_dispatch in (False, True):
            with self.subTest(cold_dispatch=cold_dispatch):
                left_marks = [(100_000, 4_000)]
                right_marks = [(200_000, 12_000)]
                if cold_dispatch:
                    left_marks.append((10_000, 4_000))
                    right_marks.append((10_000, 12_000))
                self.write_perf_run(left, events, left_frames, left_marks)
                self.write_perf_run(right, events[:-2], right_frames, right_marks)
                compared = self.perf_report(left, '--compare', right)
                latency = ('1.00 / 3.00', '3.00 / 6.00', '-2.00 / -3.00')
                if cold_dispatch:
                    expected = ('dispatch / stage-update', *latency, '0.00 / 50.00', '100.00 / 0.00', '-100.00 / +50.00')
                else:
                    expected = ('stage-update', *latency, '100.00 / 50.00', '0.00 / 0.00', '+100.00 / +50.00')
                self.assertEqual(self.perf_rows(compared), {('alt-tab', sub): expected for sub in ('(scenario)', 'press')})

    def test_probe_report_marks_failed_reps_in_single_run_and_comparison(self):
        left, right = self.out / 'left', self.out / 'right'
        events = [dict(scenario='alt-tab', rep=rep, sub=sub, t0_us=start, t1_us=start + 40_000)
                  for rep, start in enumerate((10_000, 100_000, 200_000)) for sub in (None, 'press')]
        left_frames = [dict(t_us=11_000, stage_update_us=4_000), dict(t_us=102_000, stage_update_us=12_000)]
        right_frames = [dict(t_us=13_000, stage_update_us=12_000), dict(t_us=105_000, stage_update_us=4_000),
                        dict(t_us=207_000, stage_update_us=12_000)]
        start = 'interaction-perf: alt-tab START\n'
        failure = 'interaction-perf: alt-tab ran all reps: ERROR {"rep":2,"error":"Error: Alt+Tab did not settle"}\n'
        self.write_perf_run(left, events[:-2], left_frames, log=start + failure)
        self.write_perf_run(right, events, right_frames, log=start + 'interaction-perf: alt-tab END reps=3\n')

        status = 'INCOMPLETE alt-tab (rep 2 failed, 2 reps measured)'
        single = self.perf_report(left)
        self.assertIn(status, single)
        self.assertIn('Worst input→paint 1.00 ms / 2.00 ms', single)
        compared = self.perf_report(left, '--compare', right)
        self.assertIn(f'A  {status}', compared)
        expected = ('stage-update', '1.00 / 2.00', '3.00 / 6.00', 'n/a / n/a',
                    '0.00 / 100.00', '100.00 / 50.00', 'n/a / n/a')
        self.assertEqual(self.perf_rows(compared),
                         {('alt-tab (INCOMPLETE)', sub): expected for sub in ('(scenario)', 'press')})

    def test_motion_recording_and_post_done_analysis(self):
        path = self.out / 'log.txt'
        log = ('extension: state=1 error= mode=motion\n'
               'motion: START\nmotion: wifi-share-open-back film\nmotion: END\nDONE\n')
        for analysis, failed in [('', set()),
                                 ('motion analysis: PASS (motion-analysis.txt)\n', set()),
                                 ('motion analysis: ERROR exit=1 (see motion-analysis.txt)\n', {'motion'})]:
            with self.subTest(analysis=analysis):
                path.write_text(log + analysis)
                self.assertEqual(results(path, ()), (True, failed, set()))
                if analysis.startswith('motion analysis: PASS'):
                    self.assertEqual(results(path, {'motion'}), (True, set(), set()))
        path.write_text('extension: state=1 error=\nDONE\nmotion analysis: ERROR exit=1\n')
        self.assertEqual(results(path, ()), (True, {'[outside steps]'}, set()))

    def test_select_exit_status_follows_lane_results(self):
        self.changed = ['addons/phone-link/panel.js']
        self.failure = True
        status, output = self.cli('select', 'base', '--run')
        self.assertEqual(status, 1)
        self.assertIn('FAIL s1667 — phoneLink, phonePanelMotion', output)
        self.failure = False
        status, output = self.cli('select', 'base', '--run')
        self.assertEqual(status, 0)
        self.assertIn('PASS s1667', output)

    def test_slot_two_requires_available_memory(self):
        lock = self.out / 'heavy.lock'
        for available, expected in [(probe_lanes.SLOT2_MEMORY - 1, 1), (probe_lanes.SLOT2_MEMORY, 2)]:
            with self.subTest(available=available), lock.open('a') as first:
                fcntl.flock(first, fcntl.LOCK_EX)
                output = StringIO()

                def release_first(_delay):
                    with Path(f'{lock}.2').open() as second:
                        fcntl.flock(second, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    fcntl.flock(first, fcntl.LOCK_UN)

                with (patch.object(probe_lanes, 'LOCK', lock),
                      patch.object(probe_lanes, 'available_memory', return_value=available),
                      patch.object(time, 'sleep', side_effect=release_first) as sleep,
                      redirect_stdout(output), probe_lanes.probe_slot('s2')):
                    lines = output.getvalue().splitlines()
                    self.assertEqual(lines[-1], f's2 started in slot {expected}')
                    self.assertEqual(lines[:-1], ['s2 waiting for a probe slot'] if expected == 1 else [])
                    self.assertEqual(sleep.call_count, int(expected == 1))

    def test_sweep_acquires_both_slots_in_order(self):
        lock = self.out / 'heavy.lock'
        paths = [lock, Path(f'{lock}.2')]
        flock = fcntl.flock
        acquisitions = []

        def record_lock(file, flags):
            acquisitions.append(Path(file.name))
            flock(file, flags)

        def run(*_args, **kwargs):
            self.assertTrue(kwargs['sweep'])
            self.assertEqual([path for path in acquisitions if path in paths], paths)
            for path in paths:
                with path.open() as other, self.assertRaises(BlockingIOError):
                    flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True, set(), set()

        with (patch.object(probe_lanes, 'LOCK', lock), patch.object(fcntl, 'flock', side_effect=record_lock),
              patch.object(probe_lanes, 'run_probe', side_effect=run)):
            self.assertEqual(probe_lanes.run_sweep_probe('s1', '', [], self.out), (True, set(), set()))

    def test_selected_lanes_overlap_in_separate_workers(self):
        command = self.out / 'runprobe.sh'
        command.write_text(f'#!{sys.executable}\n' + """
import os, sys, time
from pathlib import Path
path = Path(sys.argv[1])
lane = path.parent.name
markers = path.parents[2]
(markers / (lane + '.pid')).write_text(str(os.getppid()))
deadline = time.monotonic() + 5
while len(list(markers.glob('*.pid'))) < 2:
    if time.monotonic() >= deadline:
        sys.exit('other lane did not start')
    time.sleep(0.02)
path.mkdir()
(path / 'log.txt').write_text('extension: state=1 error=\\nDONE\\n')
""")
        command.chmod(0o700)
        outer = """
import sys
from pathlib import Path
import probe_lanes
probe_lanes.HERE = Path(sys.argv[1])
probe_lanes.LOCK = probe_lanes.HERE / 'heavy.lock'
probe_lanes.available_memory = lambda: probe_lanes.SLOT2_MEMORY
root = probe_lanes.HERE / 'select'
root.mkdir()
runs = [('', [], 0)]
sys.exit(probe_lanes.run_selected([('s2', runs, []), ('s1', runs, [])], root))
"""
        process = subprocess.run([sys.executable, '-B', '-c', outer, self.out], cwd=probe_lanes.HERE,
                                 capture_output=True, text=True, timeout=10)
        self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
        self.assertEqual(process.stdout.splitlines()[-2:], ['PASS s2', 'PASS s1'])
        starts = [line.split()[-1] for line in process.stdout.splitlines() if 'started in slot' in line]
        self.assertCountEqual(starts, ['1', '2'])
        self.assertNotEqual((self.out / 's1.pid').read_text(), (self.out / 's2.pid').read_text())
        self.assertFalse((self.out / 'select').exists())

    def test_sweep_stamps_only_after_every_lane_passes(self):
        stamp = self.out / 'last-sweep-sha'
        self.failure = self.flake = True
        status, output = self.cli('sweep')
        self.assertEqual(status, 1)
        self.assertIn('FAIL s1667 — phoneLink, phonePanelMotion (known flakes: shadeReveals)', output)
        self.assertFalse(stamp.exists())

        self.failure = False
        self.flake_passes_alone = False
        self.assertIn('FAIL s1667 — shadeReveals', self.cli('sweep')[1])
        self.assertFalse(stamp.exists())
        self.flake_passes_alone = True
        full_env = {path: env for path, env in self.launches if path in probe_plan.LANES}
        self.assertNotIn('notifications', full_env['s1667']['PROBE_SKIP'].split(','))
        self.assertNotIn('notifications', full_env['lt']['PROBE_SKIP'].split(','))
        self.assertIn('notifications', full_env['s2']['PROBE_SKIP'].split(','))
        for lane, env in full_env.items():
            self.assertEqual('largeTextSurfaces' in env['PROBE_SKIP'].split(','), lane != 'lt')
            self.assertEqual(env.get('MONITOR2'), os.environ.get('MONITOR2'))
            quarter = next(env for path, env in self.launches if path == f'{lane}-quarter-work-area')
            self.assertEqual((quarter['PROBE_STEPS'], quarter['MONITOR2']), ('quarterWorkArea', '1920x1080'))

        self.failure = False
        self.incomplete = True
        self.assertEqual(self.cli('sweep')[0], 1)
        self.assertFalse(stamp.exists())
        self.incomplete = False
        self.skipped = True
        self.assertEqual(self.cli('sweep')[0], 1)
        self.assertFalse(stamp.exists())
        self.skipped = False
        self.hw_failure = True
        status, output = self.cli('sweep')
        self.assertEqual(status, 1)
        self.assertIn('FAIL hw', output)
        self.assertFalse(stamp.exists())

        self.hw_failure = False
        status, output = self.cli('sweep')
        self.assertEqual(status, 0)
        self.assertIn('PASS s1667 (known flakes: shadeReveals)', output)
        self.assertIn('PASS hw', output)
        self.assertEqual(self.launches[-1][0], 'hw')
        self.assertTrue(any(path == 's1667-motion' for path, _ in self.launches))
        self.assertEqual(stamp.read_text(), 'sha\n')
        launches = len(self.launches)
        self.assertEqual(self.cli('sweep'), (0, 'Sweep already completed for sha\n'))
        self.assertEqual(len(self.launches), launches)

    def test_full_sweep_outputs_a_completion_record_for_the_wrapper(self):
        record = self.out / '.record'
        self.flake = True
        with patch.dict(os.environ, ANDROMEDA_SWEEP_RECORD=str(record)):
            self.assertEqual(self.cli('sweep')[0], 0)
        sha, payload = record.read_text().splitlines()
        verdict = json.loads(payload)
        self.assertEqual(sha, verdict['sha'])
        self.assertEqual(verdict['verdict'], 'pass')
        self.assertEqual(verdict['lanes'].keys(), probe_plan.LANES.keys())
        self.assertEqual(verdict['lanes']['s1667']['reruns'][0]['result'], 'passes alone')

    def test_sweep_no_hw_skips_hardware_and_leaves_stamp_unchanged(self):
        status, output = self.cli('sweep', '--no-hw')
        self.assertEqual(status, 0)
        self.assertIn('SKIPPED hw (--no-hw)', output)
        self.assertFalse(any(path == 'hw' for path, _ in self.launches))
        self.assertFalse((self.out / 'last-sweep-sha').exists())
        self.assertEqual(self.cli('sweep')[0], 0)
        self.assertEqual(self.launches[-1][0], 'hw')

    def test_sweep_requires_startup_in_every_greeter_run(self):
        self.missing_gdm_startup = True
        status, output = self.cli('sweep', '--no-hw')
        self.assertEqual(status, 1)
        greeter_runs = {path: env['PROBE_STEPS'].split(',') for path, env in self.launches
                        if env['SESSION_MODE'] == 'gdm'}
        self.assertEqual(greeter_runs.keys(), {f'{lane}-gdm' for lane in probe_plan.LANES} | {'s1-gdm-card'})
        for lane, steps in greeter_runs.items():
            self.assertEqual(steps[0], 'startupModules', lane)
        for lane in probe_plan.LANES:
            self.assertIn(f'SKIPPED {lane} — startupModules', output)

    def test_sweep_requires_overview_desk_exit_at_all_three_scales(self):
        self.missing_overview_desk_exit = True
        status, output = self.cli('sweep', '--no-hw')
        self.assertEqual(status, 1, output)
        runs = [(path, env['PROBE_SCALE'], env['MONITOR']) for path, env in self.launches
                if 'overviewDeskExit' in env.get('PROBE_STEPS', '').split(',')]
        self.assertEqual(runs, [('s1-steps', '1', '2560x1600'), ('s1667-steps', '1.6666667', '2560x1600'),
                                ('s2-steps', '2', '2560x1600')])
        for lane in ('s1', 's1667', 's2'):
            self.assertIn(f'SKIPPED {lane} — overviewDeskExit', output)

    def test_signals_reap_the_lane_before_unlocking(self):
        child = '''
import os, signal, subprocess, sys, time
from pathlib import Path
ready = Path(sys.argv[1])
def cleanup(signum, frame):
    time.sleep(0.1)
    ready.with_suffix('.cleaned').touch()
    sys.exit(0)
signal.signal(signal.SIGTERM, cleanup)
group = subprocess.Popen(['sleep', '60'])
detached = subprocess.Popen(['sleep', '60'], start_new_session=True)
ready.write_text(f'{os.getpid()} {group.pid} {detached.pid}')
time.sleep(60)
'''
        outer = '''
from pathlib import Path
import signal, sys
import probe_lanes
for sig in (signal.SIGINT, signal.SIGTERM):
    signal.signal(sig, probe_lanes.interrupt.handle)
probe_lanes.LOCK = sys.argv[1]
probe_lanes.available_memory = lambda: probe_lanes.SLOT2_MEMORY
root = Path(sys.argv[3])
root.mkdir()
def fake_probe(lane, mode, steps, path):
    probe_lanes.run_process([sys.executable, '-c', sys.argv[2], str(root / lane / 'pids')])
probe_lanes.run_probe = fake_probe
try:
    runs = [('', [], 0)]
    probe_lanes.run_selected([('s1', runs, []), ('s2', runs, [])], root)
except probe_lanes.ProbeInterrupted as error:
    sys.exit(128 + error.args[0])
'''
        for sig in (signal.SIGINT, signal.SIGTERM):
            with self.subTest(sig=sig):
                lock = self.out / 'test.lock'
                root = self.out / f'select-{sig}'
                markers = [root / lane / 'pids' for lane in ('s1', 's2')]
                process = subprocess.Popen([sys.executable, '-B', '-c', outer, str(lock), child, str(root)],
                                           cwd=probe_lanes.HERE, stdout=subprocess.DEVNULL)
                try:
                    deadline = time.monotonic() + 5
                    while not all(path.exists() and path.stat().st_size for path in markers) and time.monotonic() < deadline:
                        time.sleep(0.02)
                    pids = [pid for path in markers for pid in path.read_text().split()]
                    self.assertEqual(len(pids), 6)
                    process.send_signal(sig)
                    self.assertEqual(process.wait(timeout=5), 128 + sig)
                    for path in (lock, Path(f'{lock}.2')):
                        with path.open() as acquired:
                            fcntl.flock(acquired, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.assertTrue(all(path.with_suffix('.cleaned').exists() for path in markers))
                    self.assertFalse(any(Path(f'/proc/{pid}').exists() for pid in pids))
                finally:
                    if process.poll() is None:
                        process.terminate()
                        process.wait(timeout=25)

    def test_shell_environment_accepts_only_allowed_assignments(self):
        source = (probe_lanes.HERE / 'runprobe.sh').read_text()
        start = source.index(r"IFS=$' \t\n' read")
        validate = source[start:source.index('if [[ "${PROBE_STEPS', start)]
        script = 'set -e\n' + validate + 'printf "%s\\n" "${shell_env[@]}"'
        allowed = ['MALLOC_TRIM_THRESHOLD_=131072', 'GLIBC_TUNABLES=glibc.malloc.trim_threshold=131072',
                   'G_MESSAGES_DEBUG=', 'GJS_TRACE_FD=9', 'CLUTTER_DEBUG=gestures', 'COGL_DEBUG=winsys',
                   'MUTTER_DEBUG_DUMMY_MODE_SPECS=2560x1600', 'MESA_DEBUG=context', 'LD_PRELOAD=/tmp/lib*.so']
        accepted = subprocess.run(['bash', '-c', script], env=dict(os.environ, PROBE_SHELL_ENV=' \t\n'.join(allowed)),
                                  capture_output=True, text=True, timeout=5, check=True)
        self.assertEqual(accepted.stdout.splitlines(), allowed)
        for name in ['HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PATH', 'GSETTINGS_BACKEND',
                     'PROBE_OUT', 'LD_LIBRARY_PATH', 'LD_PRELOAD_EXTRA']:
            with self.subTest(name=name):
                result = subprocess.run(['bash', '-c', script],
                                        env=dict(os.environ, PROBE_SHELL_ENV=f'MESA_DEBUG=context {name}=value'),
                                        capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f'PROBE_SHELL_ENV does not allow {name}', result.stderr)
                self.assertEqual(result.stdout, '')
        malformed = subprocess.run(['bash', '-c', script], env=dict(os.environ, PROBE_SHELL_ENV='MESA_DEBUG'),
                                   capture_output=True, text=True, timeout=5)
        self.assertEqual(malformed.returncode, 1)
        self.assertIn('NAME=value assignments', malformed.stderr)

    def test_locked_probe_home_is_never_reaped_by_home(self):
        source = (probe_lanes.HERE / 'runprobe.sh').read_text()
        setup = source[source.index('H= RT= PID='):source.index('# Keep the runtime dir short')]
        here = self.out / 'tools' / 'probe'
        here.mkdir(parents=True)
        reaper = here.parent / 'reap-home.sh'
        reaper.write_text('#!/bin/bash\nprintf "%s\\n" "$1" > "$3/reaped"\n')
        reaper.chmod(0o700)
        script = self.out / 'home-setup.sh'
        script.write_text('set -e\nHERE=$1 OUT=$2 persistent_home=$3 PROBE_MODE=\n' + setup)
        shared = self.out / 'shared-home'
        shared.mkdir()
        active = self.out / 'active-output'
        active.mkdir()
        (active / 'log.txt').write_text('active probe\n')
        lock = os.open(shared, os.O_RDONLY)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            rejected = subprocess.run(['bash', script, here, active, shared], capture_output=True, text=True, timeout=5)
            self.assertEqual(rejected.returncode, 1, rejected.stderr)
            self.assertIn('PROBE_HOME is already in use', rejected.stderr)
            self.assertEqual((active / 'log.txt').read_text(), 'active probe\n')
            self.assertFalse((active / 'reaped').exists())
        finally:
            os.close(lock)

        transient = self.out / 'temporary-output'
        subprocess.run(['bash', script, here, transient, ''], check=True, timeout=5)
        reaped = Path((transient / 'reaped').read_text().strip())
        self.assertEqual(reaped.parent, transient)
        self.assertTrue(reaped.name.startswith('probe-home.'))
        self.assertFalse(reaped.exists())

    def test_reused_home_refreshes_checkout_link_and_logs_the_commit(self):
        source = (probe_lanes.HERE / 'runprobe.sh').read_text()
        setup = source[source.index('H= RT= PID='):source.index('# Keep the runtime dir short')]
        start = source.index('# Refresh the checkout link')
        refresh = source[start:source.index('if [ -n "$seed_home" ]', start)]
        script = self.out / 'refresh-checkout.sh'
        script.write_text('set -e\npersistent_home=$1 OUT=$2 EXT=$3 PROBE_MODE=\n'
                          'git() { [ "$1" = -C ] && [ "$3 $4 $5" = "rev-parse --verify HEAD" ] && cat "$2/commit"; }\n'
                          + setup + refresh)
        shared = self.out / 'shared-home'
        link = shared / '.local/share/gnome-shell/extensions/andromeda@kent'
        for index in range(2):
            checkout = self.out / f'checkout {index}'
            checkout.mkdir()
            commit = str(index + 1) * 40
            (checkout / 'commit').write_text(commit + '\n')
            output = self.out / f'run-{index}'
            subprocess.run(['bash', script, shared, output, checkout], check=True, timeout=5)
            self.assertEqual(link.readlink(), checkout)
            self.assertEqual((output / 'log.txt').read_text(), f'checkout: path={checkout} commit={commit}\n')
        self.assertFalse((self.out / 'checkout 0' / 'andromeda@kent').exists())

    def test_first_use_rewrites_monitors_for_a_reused_home(self):
        source = (probe_lanes.HERE / 'runprobe.sh').read_text()
        start = source.index('if [ -n "$first_driver" ]', source.index('\nPY_KEYS\n'))
        writer = source[start:source.index('MONITOR_ENV=()', start)]
        script = self.out / 'write-monitors.sh'
        script.write_text('set -e\nH=$1 PROBE_SCALE=$2 MONITOR2=$3 PROBE_SCALE2=$4\n'
                          'first_driver=1 PERF_FIRST=search seed_home= MONITOR=2560x1600@120\n' + writer)
        home = self.out / 'reused-home'
        config = home / '.config' / 'monitors.xml'
        config.parent.mkdir(parents=True)
        config.write_text('old configuration')

        subprocess.run(['bash', script, home, '1.6666667', '1920x1080', '2'], check=True, timeout=5)
        primary, second = ET.parse(config).findall('./configuration/logicalmonitor')
        self.assertAlmostEqual(float(primary.findtext('scale')), 1.6666667)
        self.assertEqual(primary.findtext('monitor/mode/rate'), '120')
        self.assertEqual(second.findtext('x'), '1536')
        self.assertEqual(float(second.findtext('scale')), 2)

        subprocess.run(['bash', script, home, '1', '', '1'], check=True, timeout=5)
        primary, = ET.parse(config).findall('./configuration/logicalmonitor')
        self.assertEqual(float(primary.findtext('scale')), 1)

    def test_stop_shell_waits_before_signaling_wrapper(self):
        source = (probe_lanes.HERE / 'runprobe.sh').read_text()
        cleanup = source[source.index('H= RT= PID='):source.index('# Keep Shell caches')]
        runner = 'set -e\n' + cleanup + '''
RT=$1
keep_home=1
fusermount3() { :; }
"$2" -c "$3" "$RT" &
PID=$!
while [ ! -s "$RT/probe-shell.pid" ]; do sleep 0.01; done
touch "$RT/ready"
if [ "$4" = normal ]; then
    stop_shell
else
    wait "$PID"
fi
'''
        wrapper = '''
import os, signal, sys, time
from pathlib import Path
root = Path(sys.argv[1])
def record(event):
    with (root / 'events').open('a') as log:
        print(event, file=log)
def stop_wrapper(signum, frame):
    record('wrapper signaled')
    sys.exit(0)
def stop_shell(signum, frame):
    time.sleep(0.2)
    record('shell disabled')
    sys.exit(0)
signal.signal(signal.SIGTERM, stop_wrapper)
shell_pid = os.fork()
if shell_pid == 0:
    signal.signal(signal.SIGTERM, stop_shell)
    (root / 'probe-shell.pid').write_text(str(os.getpid()))
else:
    os.waitpid(shell_pid, 0)
while True:
    signal.pause()
'''
        for sig in (None, signal.SIGINT, signal.SIGTERM):
            with self.subTest(sig=sig):
                root = self.out / str(sig)
                root.mkdir()
                process = subprocess.Popen(['bash', '-c', runner, 'runner', root, sys.executable, wrapper,
                                            'interrupt' if sig else 'normal'], start_new_session=True)
                try:
                    deadline = time.monotonic() + 5
                    while not (root / 'ready').exists() and time.monotonic() < deadline:
                        time.sleep(0.01)
                    self.assertTrue((root / 'ready').exists())
                    if sig:
                        process.send_signal(sig)
                    self.assertEqual(process.wait(timeout=5), 128 + sig if sig else 0)
                    expected = ['shell disabled', 'wrapper signaled']
                    self.assertEqual((root / 'events').read_text().splitlines(), expected)
                finally:
                    if process.poll() is None:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.wait(timeout=5)

    def test_native_profile_is_reaped(self):
        source = (probe_lanes.HERE / 'runprobe.sh').read_text()
        cleanup = source[source.index('H= RT= PID='):source.index('# Keep Shell caches')]
        runner = 'set -e\n' + cleanup + '''
OUT=$1
RT=$OUT
keep_home=1
PROBE_MUTTER_PROFILE=
fusermount3() { :; }
PATH="$2:$PATH"
echo 12345 > "$RT/probe-shell.pid"
if [ "$3" = missing ]; then
    command() { return 1; }
    start_native
    exit 0
fi
start_native
while [ ! -s "$RT/perf-pid" ]; do sleep 0.01; done
case "$3" in
    normal) stop_native ;;
    refuses) while kill -0 "$native_pid" 2>/dev/null; do sleep 0.01; done ;;
    interrupt) while :; do sleep 0.01; done ;;
esac
'''
        perf = self.out / 'perf'
        perf.write_text(f'#!{sys.executable}\n' + '''
import os, signal, sys
from pathlib import Path
data = Path(sys.argv[-1])
assert sys.argv[1:-1] == ['record', '-g', '-e', 'cpu-clock:u', '-p', '12345', '-o']
signal.signal(signal.SIGTERM, lambda signum, frame: sys.exit(128 + signum))
marker = data.with_name('perf-pid')
marker.write_text(str(os.getpid()))
if data.parent.name == 'refuses':
    sys.exit('mock perf refused to attach')
data.write_text('mock capture')
while True:
    signal.pause()
''')
        perf.chmod(0o700)
        cases = [('normal', None), ('missing', None), ('refuses', None),
                 ('interrupt', signal.SIGINT), ('interrupt', signal.SIGTERM)]
        for case, sig in cases:
            with self.subTest(case=case, signal=sig):
                root = self.out / (case if sig is None else f'{case}-{sig}')
                root.mkdir()
                process = subprocess.Popen(['bash', '-c', runner, 'runner', root, self.out, case],
                                           stderr=subprocess.PIPE, text=True, start_new_session=True)
                try:
                    ready = root / {'missing': 'native-profile-started', 'refuses': 'perf-pid'}.get(case, 'native.perf.data')
                    # Generous limits: the unit suite runs beside probe jobs, and a loaded host can take
                    # seconds to start the runner or reap its mock perf (passes alone in well under 1 s).
                    deadline = time.monotonic() + 30
                    while not ready.exists() and time.monotonic() < deadline:
                        time.sleep(0.01)
                    self.assertTrue(ready.exists())
                    if sig:
                        process.send_signal(sig)
                    _, stderr = process.communicate(timeout=30)
                    self.assertEqual(process.returncode, 128 + sig if sig else 0, stderr)
                    if case != 'missing':
                        self.assertFalse(Path('/proc', (root / 'perf-pid').read_text()).exists())
                    if case == 'missing':
                        self.assertEqual(stderr.splitlines(), ['probe runner: native profiling unavailable (perf is missing)'])
                        self.assertEqual((root / 'native-perf.log').read_text(), stderr)
                    elif case == 'refuses':
                        self.assertEqual(len(stderr.splitlines()), 1)
                        self.assertIn('native profiling unavailable', stderr)
                        self.assertIn('mock perf refused to attach', (root / 'native-perf.log').read_text())
                    else:
                        self.assertEqual(stderr, '')
                finally:
                    if process.poll() is None:
                        os.killpg(process.pid, signal.SIGKILL)
                        process.communicate(timeout=5)


if __name__ == '__main__':
    unittest.main()
