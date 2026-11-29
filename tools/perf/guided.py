#!/usr/bin/python3
# Guided live recording: python3 tools/perf/guided.py [name]
# Records the live shell's frame timings while you follow the prompts.
# Recordings go under ANDROMEDA_SCRATCH/perf, with $HOME/ct as the default scratch directory.
import os, sys, time, json, subprocess
name = sys.argv[1] if len(sys.argv) > 1 else 'live1'
here = os.path.dirname(os.path.abspath(__file__))
scratch = os.environ.get('ANDROMEDA_SCRATCH') or os.path.expanduser('~/ct')
recording = os.path.join(scratch, 'perf', name)
STEPS = [
    ('idle', 10, 'Hands off: don\'t touch anything.'),
    ('pointer', 10, 'Move the pointer around in big circles over windows and the desktop.'),
    ('overview', 16, 'Open and close the overview (Super key) several times, with a short pause each time.'),
    ('desks', 16, 'Switch desks back and forth (4-finger swipe and/or keyboard shortcut).'),
    ('quick-settings', 14, 'Open and close Quick Settings; open one detail page (Wi-Fi) and go back.'),
    ('calendar-notifs', 12, 'Open and close the calendar / notification panel a few times.'),
    ('launcher', 16, 'Open the app launcher, scroll through it, type a search, close it.'),
    ('window-drag', 16, 'Drag a window around; snap it to the left and right halves; maximize/restore it.'),
    ('taskbar', 14, 'Hover taskbar icons to show previews; open and close a small app (e.g. Calculator).'),
    ('browser-scroll', 14, 'Scroll a long web page in Brave up and down.'),
    ('alt-tab', 10, 'Alt+Tab between windows several times.'),
]
total = sum(s[1] for s in STEPS) + 3 * len(STEPS) + 5
cap = recording + '.syscap'
os.makedirs(os.path.dirname(cap), exist_ok=True)
rec = subprocess.Popen([sys.executable, os.path.join(here, 'capture.py'), cap, str(total)])
time.sleep(2)
marks = []
print('\nRecording %d s. Follow each prompt; each step has a 3 s get-ready countdown.\n' % total, flush=True)
for key, secs, text in STEPS:
    print('\n\033[1m=== NEXT: %s ===\033[0m\n  %s' % (key, text), flush=True)
    for i in (3, 2, 1):
        print('  starting in %d...' % i, flush=True); time.sleep(1)
    print('  \033[1;32mGO (%d s)\033[0m' % secs, flush=True)
    marks.append({'name': key, 't': time.monotonic_ns()})
    time.sleep(secs)
    marks.append({'name': key + ' (gap)', 't': time.monotonic_ns()})
    print('  stop.', flush=True)
with open(recording + '.steps.json', 'w') as steps:
    json.dump(marks, steps)
print('\nAll steps done; finishing the recording...', flush=True)
rec.wait()
print('Saved %s. You can tell Claude it\'s done.' % cap)
