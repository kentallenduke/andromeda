// Validate the probe catalog without importing Shell or starting a display.
import {probeSource} from './probe-source.mjs';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stepNames = new Set([...probeSource()
    .matchAll(/\bstep\s*\(\s*['"]([^'"\n]+)['"]/g)].map(match => match[1]));

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

function strings(value, path) {
    check(Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim().length) &&
        new Set(value).size === value.length, path + ' must be an array of unique nonempty strings');
}

function* featureFiles(dir) {
    const entries = dir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        for (let info; (info = entries.next_file(null));) {
            const file = dir.get_child(info.get_name());
            if (info.get_file_type() === Gio.FileType.DIRECTORY)
                yield* featureFiles(file);
            else if (info.get_name().endsWith('.js'))
                yield root.get_relative_path(file);
        }
    } finally {
        entries.close(null);
    }
}

function validate() {
    const data = JSON.parse(read('tools/probe/coverage.json'));
    check(object(data) && Object.keys(data).length === 2 && object(data.areas) &&
        Object.keys(data.areas).length > 0, 'expected a "broad" array and an "areas" object');
    strings(data.broad, 'broad');
    check(data.broad.length > 0, 'add shared default steps to "broad"');
    const byStep = new Map();
    const globs = [];
    for (const [name, area] of Object.entries(data.areas)) {
        const path = 'areas.' + name;
        const fields = ['globs', 'css', 'steps', 'modes', 'needs', 'scaled', 'secs'];
        check(name.trim() && object(area) && fields.every(key => Object.hasOwn(area, key)) &&
            Object.keys(area).every(key => fields.includes(key) || ['lanes', 'text_scale'].includes(key)),
        path + ' must contain globs, css, steps, modes, needs, scaled, and secs');
        for (const key of ['globs', 'css', 'steps', 'modes', 'needs'])
            strings(area[key], path + '.' + key);
        check(typeof area.scaled === 'boolean', path + '.scaled must be a boolean');
        if (Object.hasOwn(area, 'lanes')) {
            strings(area.lanes, path + '.lanes');
            check(area.lanes.length && area.lanes.every(lane => ['s1', 's1667', 's2', 'lt'].includes(lane)),
                path + '.lanes must select supported lanes');
        }
        if (Object.hasOwn(area, 'text_scale')) {
            check(area.text_scale === 1.25 && area.scaled && (!area.lanes || area.lanes.includes('lt')),
                path + '.text_scale must use the Large Text lane factor');
        }
        check(area.steps.length > 0 && object(area.secs), path + ' needs steps and a secs object');
        check(area.modes.every(mode => /^[a-z0-9-]+$/.test(mode)), path + '.modes must contain mode names');
        globs.push(...area.globs);
        for (const step of area.steps) {
            check(stepNames.has(step), 'remove ' + JSON.stringify(step) + ' from ' + path + '.steps and .secs');
            check(!byStep.has(step), 'keep ' + JSON.stringify(step) + ' in exactly one area.steps array');
            check(Number.isFinite(area.secs[step]) && area.secs[step] >= 0,
                'add a nonnegative time for ' + JSON.stringify(step) + ' to ' + path + '.secs');
            byStep.set(step, area);
        }
        check(Object.keys(area.secs).every(step => area.steps.includes(step)),
            path + '.secs has an entry missing from ' + path + '.steps');
    }
    const missing = [];
    for (const step of stepNames) {
        if (!byStep.has(step))
            missing.push('add ' + JSON.stringify(step) + ' to the appropriate areas.<area>.steps and .secs');
    }
    for (const file of featureFiles(root.get_child('features'))) {
        if (!globs.some(glob => GLib.pattern_match_simple(glob, file)))
            missing.push('add ' + JSON.stringify(file) + ' to the appropriate areas.<area>.globs');
    }
    check(!missing.length, missing.join('\n'));

    function visit(step, seen, visiting) {
        check(byStep.has(step), 'remove or map missing step ' + JSON.stringify(step) + ' referenced by broad or needs');
        check(!visiting.has(step), 'remove the prerequisite cycle through ' + JSON.stringify(step) + ' from areas.<area>.needs');
        if (seen.has(step))
            return;
        visiting.add(step);
        for (const need of byStep.get(step).needs)
            visit(need, seen, visiting);
        visiting.delete(step);
        seen.add(step);
    }
    for (const step of byStep.keys())
        visit(step, new Set(), new Set());
    const broad = new Set();
    for (const step of data.broad)
        visit(step, broad, new Set());
    let secs = 0;
    for (const step of broad) {
        const area = byStep.get(step);
        check(!area.modes.length, 'remove the mode-specific step ' + JSON.stringify(step) + ' from broad');
        secs += area.secs[step];
    }
    check(secs <= 240, 'trim "broad" to 240 seconds including prerequisites');
    print('Probe coverage maps ' + byStep.size + ' steps');
}

try {
    validate();
} catch (error) {
    printerr('tools/probe/coverage.json\n' + error.message);
    System.exit(1);
}
