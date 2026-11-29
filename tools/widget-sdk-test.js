import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {parseManifest, parseLayout, ROLES, RADII, TYPE_SCALE, NODE_TYPES, MAX_DOCUMENT} from '../lib/widgets/declarativeModel.js';
import {parseProviderLayout} from '../lib/widgets/providersModel.js';
import {packageProcess} from '../lib/widgets/thirdPartyIO.js';
import {manifestBase, invalidManifests, invalidNodes, invalidUris, invalidCommands} from './widget-sdk-cases.js';

const repo = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(repo.resolve_relative_path(path).load_contents(null)[1]);
const manifestSchema = JSON.parse(read('docs/widgets/manifest.schema.json'));
const layoutSchema = JSON.parse(read('docs/widgets/layout.schema.json'));
let checks = 0;
function assert(value, message) { if (!value) throw new Error(message); checks++; }
const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Offline 2020-12 subset used by these schemas. Unknown keywords fail loudly.
// prefixItems/items, contains, and embedded $id resources use 2020-12 semantics.
const keywords = new Set(['$schema', '$id', '$ref', '$defs', '$comment', 'title', 'description', 'default',
    'type', 'const', 'enum', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'required', 'properties',
    'additionalProperties', 'propertyNames', 'minProperties', 'maxProperties', 'minItems', 'maxItems',
    'prefixItems', 'items', 'contains', 'minContains', 'maxContains', 'minLength', 'maxLength', 'pattern',
    'minimum', 'maximum']);
function schemaCheck(schema) {
    if (typeof schema === 'boolean') return;
    for (const key of Object.keys(schema)) assert(keywords.has(key), `Supported schema keyword: ${key}`);
    for (const key of ['$defs', 'properties']) for (const child of Object.values(schema[key] ?? {})) schemaCheck(child);
    for (const key of ['allOf', 'anyOf', 'oneOf', 'prefixItems']) for (const child of schema[key] ?? []) schemaCheck(child);
    for (const key of ['not', 'if', 'then', 'items', 'contains', 'propertyNames', 'additionalProperties'])
        if (own(schema, key)) schemaCheck(schema[key]);
}
function valid(schema, value, resource = schema) {
    if (typeof schema === 'boolean') return schema;
    if (schema.$id) resource = schema;
    const test = (child, item = value) => valid(child, item, resource);
    if (schema.$ref) {
        if (!schema.$ref.startsWith('#/')) throw new Error(`Unsupported reference: ${schema.$ref}`);
        const target = schema.$ref.slice(2).split('/').reduce((node, part) => node[part.replaceAll('~1', '/').replaceAll('~0', '~')], resource);
        if (!target) throw new Error(`Unresolved reference: ${schema.$ref}`);
        if (!test(target)) return false;
    }
    if (schema.type) {
        const types = {object: object(value), array: Array.isArray(value), string: typeof value === 'string',
            number: Number.isFinite(value), integer: Number.isInteger(value), boolean: typeof value === 'boolean', null: value === null};
        if (!types[schema.type]) return false;
    }
    if (own(schema, 'const') && !equal(value, schema.const)) return false;
    if (schema.enum && !schema.enum.some(item => equal(value, item))) return false;
    if (schema.allOf && !schema.allOf.every(child => test(child))) return false;
    if (schema.anyOf && !schema.anyOf.some(child => test(child))) return false;
    if (schema.oneOf && schema.oneOf.filter(child => test(child)).length !== 1) return false;
    if (own(schema, 'not') && test(schema.not)) return false;
    if (own(schema, 'if') && test(schema.if) && own(schema, 'then') && !test(schema.then)) return false;
    if (typeof value === 'number' && (own(schema, 'minimum') && value < schema.minimum || own(schema, 'maximum') && value > schema.maximum)) return false;
    if (typeof value === 'string') {
        if (own(schema, 'minLength') && [...value].length < schema.minLength || own(schema, 'maxLength') && [...value].length > schema.maxLength) return false;
        if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return false;
    }
    if (object(value)) {
        const keys = Object.keys(value);
        if (own(schema, 'minProperties') && keys.length < schema.minProperties || own(schema, 'maxProperties') && keys.length > schema.maxProperties) return false;
        if (schema.required?.some(key => !own(value, key))) return false;
        for (const key of keys) {
            if (schema.propertyNames && !test(schema.propertyNames, key)) return false;
            if (own(schema.properties ?? {}, key)) { if (!test(schema.properties[key], value[key])) return false; }
            else if (own(schema, 'additionalProperties') && !test(schema.additionalProperties, value[key])) return false;
        }
    }
    if (Array.isArray(value)) {
        if (own(schema, 'minItems') && value.length < schema.minItems || own(schema, 'maxItems') && value.length > schema.maxItems) return false;
        for (const [i, item] of value.entries()) {
            const child = schema.prefixItems?.[i] ?? schema.items;
            if (child !== undefined && !test(child, item)) return false;
        }
        if (schema.contains) {
            const count = value.filter(item => test(schema.contains, item)).length;
            if (count < (schema.minContains ?? 1) || count > (schema.maxContains ?? Infinity)) return false;
        }
    }
    return true;
}
for (const schema of [manifestSchema, layoutSchema]) {
    assert(schema.$schema === 'https://json-schema.org/draft/2020-12/schema', 'Draft 2020-12');
    schemaCheck(schema);
}
// Sanity-check the evaluator independently of widget data.
assert(!valid({type: 'object', required: ['x']}, {}), 'required');
assert(valid({prefixItems: [{const: 1}], items: false}, [1]) && !valid({prefixItems: [{const: 1}], items: false}, [1, 2]), '2020-12 tuple semantics');
assert(!valid({contains: {const: 1}, maxContains: 1}, [1, 1]), 'contains budget');
assert(!valid({oneOf: [{type: 'number'}, {type: 'integer'}]}, 1), 'oneOf requires exactly one');
assert(!valid({if: {const: 1}, then: false}, 1) && valid({if: {const: 1}, then: false}, 2), 'conditional');
assert(!valid({additionalProperties: false}, {x: true}), 'additionalProperties');
assert(!valid({maxLength: 1}, 'ab') && valid({maxLength: 1}, '😀'), 'Unicode code points');
print('schema validator: built-in offline 2020-12 subset; no schema checks skipped');

const text = value => ({type: 'text', text: value});
const doc = tree => ({format: 1, layouts: {'2x1': tree}});
const accepts = callback => { try { const result = callback(); return !result.warnings?.length; } catch (_) { return false; } };
function badManifest(value) {
    assert(!accepts(() => parseManifest(value, manifestBase.id)), 'Model rejects manifest');
    assert(!valid(manifestSchema, value), `Schema rejects manifest: ${JSON.stringify(value).slice(0, 150)}`);
}
function badLayout(value) {
    assert(!accepts(() => parseLayout(value)), 'Model rejects or warns on layout');
    assert(!valid(layoutSchema, value), `Schema rejects layout: ${JSON.stringify(value).slice(0, 150)}`);
}
for (const patch of invalidManifests) badManifest({...manifestBase, ...patch});
for (const node of invalidNodes) badLayout(doc({type: 'column', children: [text('Safe'), node]}));
for (const node of [{type: 'unknown'}, {...text('Hidden'), visible: false}, {type: 'spacer'}, {type: 'divider'}, {type: 'row', children: []}]) badLayout(doc(node));
for (const patch of [{background: 'primary'}, {format: 2}, {layouts: {}}, {layouts: {'9x1': text('x')}}, {layouts: null}]) badLayout({...doc(text('x')), ...patch});
for (const uri of invalidUris) badLayout({...doc(text('x')), action: {type: 'open-uri', uri}});
for (const command of invalidCommands) badLayout({...doc(text('x')), action: {type: 'command', command}});
for (const path of ['/tmp/a', '../a', 'a/../b', 'a\\b', 'a\0b', 'a//b']) badManifest({...manifestBase, layout: path});
let deep = text('deep');
for (let i = 0; i < 12; i++) deep = {type: 'column', children: [deep]};
badLayout(doc({type: 'row', children: [text('Safe'), deep]}));

assert(equal(layoutSchema.$defs.role.enum, ROLES), 'Every role matches model');
assert(equal(layoutSchema.$defs.node.properties.type.enum, NODE_TYPES), 'Every vocabulary node matches model');
assert(equal(layoutSchema.$defs.node.properties.radius.enum, Object.keys(RADII)), 'Every radius matches model');
const textBranch = layoutSchema.$defs.node.allOf.find(branch => branch.if.properties.type.enum.includes('text'));
assert(equal(textBranch.then.properties.style.enum, Object.keys(TYPE_SCALE)), 'Every text style matches model');
for (const role of ROLES) assert(valid(layoutSchema, doc({...text('Role'), color: role})), `Schema accepts ${role}`);
for (const radius of Object.keys(RADII)) assert(valid(layoutSchema, doc({...text('Radius'), radius})), `Schema accepts ${radius}`);
for (let size = 1; size <= 8; size++) for (let min = 1; min <= 8; min++) for (let max = 1; max <= 8; max++) {
    const value = {...manifestBase, spans: [size, size], minSpans: [min, min], maxSpans: [max, max]};
    assert(valid(manifestSchema, value) === accepts(() => parseManifest(value, value.id)), 'Finite span comparison agreement');
}
for (const patch of [{future: true}, {group: ''}, {refreshOn: ['add', 'add']}, {commands: {refresh: {argv: ['./refresh']}}},
    {commands: {go: {argv: ['/usr/bin/printf', '', 'a; $(literal)']}}}, {spans: undefined}, {icon: '.'}]) {
    const value = JSON.parse(JSON.stringify({...manifestBase, ...patch}));
    assert(valid(manifestSchema, value) === accepts(() => parseManifest(value, value.id)), 'Manifest defaults and forward compatibility');
}
const vocabulary = [{type: 'row', children: [text('row')]}, {type: 'column', children: [text('column')]},
    {type: 'stack', children: [text('stack')]}, {type: 'row', children: [{type: 'spacer'}, {type: 'divider'}, text('x')]},
    text('plain <b>text</b>'), {type: 'icon', name: 'computer-symbolic'}, {type: 'icon', file: 'art/icon.svg'},
    {type: 'image', file: 'photo.png'}, {type: 'progress', value: 0.5}, {type: 'button', label: 'Refresh', action: {type: 'refresh'}}];
for (const node of vocabulary) assert(valid(layoutSchema, doc(node)) && accepts(() => parseLayout(doc(node))), `Vocabulary ${node.type}`);

// These checks need serialized input or aggregation across recursive branches;
// JSON Schema has neither byte lengths nor a recursive sum operator. Depth is
// expressible and tested above. Filesystem/process/registry tests have no JSON instance.
const exceptions = [
    'folder/id mismatch and asset containment: external filesystem state',
    '256 KB document limit (including trailing whitespace): serialized UTF-8 bytes',
    '200 nodes across all layout trees: sum across recursive branches',
    '4 images per layout tree: sum across recursive branches',
    'zip paths, symlinks, entry/size budgets, command failures, and registry lifecycle: package/runtime state',
];
assert(!accepts(() => parseManifest(manifestBase, 'com.example.Other')), 'Folder/id check stays in model');
assert(!accepts(() => parseLayout(JSON.stringify(doc(text('x'))) + ' '.repeat(MAX_DOCUMENT))), 'Serialized byte budget');
for (const tree of [{type: 'column', children: Array.from({length: 201}, () => text('x'))},
    {type: 'column', children: Array.from({length: 5}, () => ({type: 'image', file: 'photo.png'}))}])
    assert(!accepts(() => parseLayout(doc(tree))) && valid(layoutSchema, doc(tree)), 'Document aggregation stays in model');
print(`Model-only cases:\n${exceptions.map(reason => `  - ${reason}`).join('\n')}`);

// Run the same pure scheme builder as the theme, including its neutral palettes.
// The public table must change if the vendored Material code or defaults change.
const guide = read('docs/widgets/README.md');
const colorSource = read('features/dynamicColor.js'), colorDeps = {Gio, GLib};
for (const [, names, path] of colorSource.matchAll(/import \{([^}]+)\} from '([^']*material-color-utilities[^']+)'/g)) {
    const module = await import(repo.get_child('features').resolve_relative_path(path).get_uri());
    for (const name of names.split(',').map(value => value.trim())) colorDeps[name] = module[name];
}
const buildScheme = new Function(...Object.keys(colorDeps), colorSource.slice(0, colorSource.indexOf('export class DynamicColorFeature'))
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '') + '\nreturn buildScheme;')(...Object.values(colorDeps));
const light = buildScheme(0xff1b6ef3, false, 'standard', 'standard').roles;
const dark = buildScheme(0xff1b6ef3, true, 'standard', 'standard').roles;
for (const role of ROLES) assert(guide.includes(`| \`${role}\` | \`${colorDeps.hexFromArgb(light[role])}\` | \`${colorDeps.hexFromArgb(dark[role])}\` |`),
    `Documented ${role} light/dark swatches match vendored Material code`);
for (const [, block] of guide.matchAll(/```json\n([\s\S]*?)\n```/g)) {
    const value = JSON.parse(block);
    if (value.id) assert(valid(manifestSchema, value) && accepts(() => parseManifest(value, value.id)), 'Guide manifest example');
    else {
        const document = value.layouts ? value : doc(value);
        assert(valid(layoutSchema, document) && accepts(() => parseLayout(document)), 'Guide layout/vocabulary example');
    }
}

const temporary = GLib.dir_make_tmp('andromeda-widget-sdk-test-XXXXXX');
function cli(args, success = true, executable = false) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    launcher.set_cwd(temporary);
    const path = repo.get_child('tools').get_child('andromeda-widget').get_path();
    const child = launcher.spawnv(executable ? [path, ...args] : ['gjs', '-m', path, '--', ...args]);
    const [, stdout, stderr] = child.communicate_utf8(null, null);
    assert(child.get_successful() === success && (success || child.get_exit_status() === 1), `CLI ${args[0]}: ${stdout}${stderr}`);
    return stdout + stderr;
}
async function rejectsWorker(operation, args, reason) {
    let message = '';
    try { await packageProcess(operation, args); } catch (error) { message = error.message; }
    assert(message.includes(reason), `Worker rejects ${operation}: ${reason}`);
}
try {
    for (const name of ['Hello', 'Uptime', 'Disk']) {
        const folder = repo.resolve_relative_path(`docs/widgets/samples/com.andromeda.sample.${name}`).get_path();
        const sample = await packageProcess('inspect', [folder]);
        assert(accepts(() => parseManifest(sample.manifest, folder)) && valid(manifestSchema, JSON.parse(sample.manifest)), `${name} manifest model/schema`);
        for (const key of ['layout', 'preview']) assert(accepts(() => parseLayout(sample[key])) && valid(layoutSchema, JSON.parse(sample[key])), `${name} ${key} model/schema`);
        if (name === 'Uptime') {
            const output = await packageProcess('command', [folder, JSON.stringify(['./uptime.sh'])]);
            assert(accepts(() => parseLayout(output)) && valid(layoutSchema, output), 'Uptime command output model/schema');
        }
        cli(['validate', folder]);
    }
    const providerPreview = JSON.parse(read('docs/widgets/samples/provider/widgets/counter-preview.json'));
    assert(accepts(() => parseLayout(providerPreview)) && valid(layoutSchema, providerPreview), 'Provider preview model/schema');
    const providerLayout = new Function(read('docs/widgets/samples/provider/app.js').match(/function layout\(state\) \{[\s\S]*?\n\}/)[0] + '; return layout;')();
    for (const count of [0, 17, -3]) {
        const value = JSON.parse(providerLayout({count, step: 2}));
        assert(accepts(() => parseProviderLayout(JSON.stringify(value), [])) && valid(layoutSchema, value), 'Generated provider layouts model/schema');
    }
    const providerAsset = doc({type: 'image', file: 'file:///tmp/example/cache/photo.png'});
    assert(accepts(() => parseProviderLayout(JSON.stringify(providerAsset), ['/tmp/example/cache'])) &&
        valid(layoutSchema.$defs.providerDocument, providerAsset), 'Provider URI schema profile');
    const minimal = read('docs/widgets/samples/provider/minimal.js');
    const gjsLayout = new Function('counts', minimal.match(/function layout\(instance\) \{[\s\S]*?\n\}/)[0] + '; return layout;')(new Map([['preview', 7]]));
    const minimalDocument = JSON.parse(gjsLayout('preview'));
    assert(valid(layoutSchema, minimalDocument) && accepts(() => parseProviderLayout(JSON.stringify(minimalDocument), [])), 'Minimal GJS provider output');
    const pythonSource = read('docs/widgets/samples/provider/provider.py');
    const python = Gio.Subprocess.new(['python3', '-I', '-c', `import ast, json, sys
source = ast.parse(sys.argv[1])
cls = next(node for node in source.body if isinstance(node, ast.ClassDef))
layout = next(node for node in cls.body if isinstance(node, ast.FunctionDef) and node.name == 'layout')
module = ast.Module(body=[layout], type_ignores=[])
scope = {'json': json}
exec(compile(module, '<provider layout>', 'exec'), scope)
print(scope['layout'](type('State', (), {'counts': {'preview': 7}})(), 'preview'))`, pythonSource],
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, pythonOutput, pythonError] = python.communicate_utf8(null, null);
    assert(python.get_successful(), `Python provider syntax and layout: ${pythonError}`);
    assert(valid(layoutSchema, JSON.parse(pythonOutput)) && accepts(() => parseProviderLayout(pythonOutput, [])), 'Python provider output');
    for (const [language, filename] of [['js', 'minimal.js'], ['python', 'provider.py'], ['xml', 'provider.xml']]) {
        const block = [...guide.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)\\n```', 'g'))][0][1];
        assert(read(`docs/widgets/samples/provider/${filename}`).trim() === block, `${filename} matches the guide`);
    }
    const xml = Gio.DBusNodeInfo.new_for_xml(read('docs/widgets/samples/provider/provider.xml'));
    assert(xml.interfaces[0].name === 'org.gnome.Andromeda.WidgetProvider1' &&
        xml.interfaces[0].methods.map(method => method.name).join() === 'GetLayout,Activate,InstanceAdded,InstanceRemoved', 'Provider example interface');

    const hello = repo.resolve_relative_path('docs/widgets/samples/com.andromeda.sample.Hello').get_path();
    cli(['pack', hello]);
    const packed = `${temporary}/com.andromeda.sample.Hello.andromeda-widget`;
    const first = Gio.File.new_for_path(packed).load_contents(null)[1];
    cli(['pack', hello]);
    assert(equal([...first], [...Gio.File.new_for_path(packed).load_contents(null)[1]]), 'Packing is deterministic');
    cli(['validate', packed]);
    const staged = await packageProcess('prepare', [packed, `${temporary}/cache`]);
    const manifest = parseManifest(staged.manifest, staged.folder);
    const installRoot = `${temporary}/widgets`;
    await packageProcess('install', [staged.folder, installRoot, manifest.id]);
    const roundTrip = await packageProcess('inspect', [`${installRoot}/${manifest.id}`]);
    assert(accepts(() => parseLayout(roundTrip.layout)), 'Pack prepare/install round trip');
    const wrongFolder = `${temporary}/wrong-folder`;
    Gio.File.new_for_path(wrongFolder).make_directory(null);
    GLib.file_set_contents(`${wrongFolder}/manifest.json`, staged.manifest);
    await rejectsWorker('install', [wrongFolder, installRoot, manifest.id, '--link'], 'Widget id changed');
    await rejectsWorker('install', [staged.folder, installRoot, 'com.example.Wrong', '--link'], 'Widget id changed');
    await rejectsWorker('install', [staged.folder, installRoot, '../escape', '--link'], 'Invalid widget id');
    await rejectsWorker('remove', [installRoot, '../escape', `${temporary}/cache`], 'Invalid widget id');
    await rejectsWorker('install', [staged.folder, installRoot, manifest.id, '--unknown'], 'Expected install');
    for (const suffix of ['', '.Command']) {
        const id = `com.example.Scaffold${suffix}`;
        cli(['new', id, ...(suffix ? ['--command'] : [])], true, Boolean(suffix));
        cli(['validate', `${temporary}/${id}`]);
        const data = await packageProcess('inspect', [`${temporary}/${id}`]);
        assert(valid(manifestSchema, JSON.parse(data.manifest)) && valid(layoutSchema, JSON.parse(data.layout)), 'Scaffold schema validation');
        assert(Object.keys(parseLayout(data.layout).layouts).length === 2, 'Scaffold has two sizes');
        if (suffix) {
            const output = await packageProcess('command', [`${temporary}/${id}`, JSON.stringify(['./refresh.sh'])]).catch(() => null);
            assert(output && accepts(() => parseLayout(output)) && valid(layoutSchema, output), 'Scaffold refresh prints a valid layout');
            cli(['pack', `${temporary}/${id}`]);
            const commandStage = await packageProcess('prepare', [`${temporary}/${id}.andromeda-widget`, `${temporary}/cache`]);
            const packedOutput = await packageProcess('command', [commandStage.folder, JSON.stringify(['./refresh.sh'])]);
            assert(accepts(() => parseLayout(packedOutput)), 'Pack preserves command executable permissions');
            await packageProcess('cleanup', [commandStage.temporary, `${temporary}/cache`]);
        }
    }
    cli(['new', 'com.example.Scaffold'], false);
    cli(['new', '../unsafe'], false);
    const bad = `${temporary}/com.example.Scaffold/layout.json`;
    GLib.file_set_contents(bad, JSON.stringify(doc({type: 'row', children: [text('Safe'), {type: 'progress', value: 2}]})));
    assert(cli(['validate', `${temporary}/com.example.Scaffold`], false).includes('$.layouts["2x1"].children[1].value'), 'Errors identify the source JSON path');
    cli(['pack', `${temporary}/com.example.Scaffold`], false);
    cli(['validate', `${temporary}/missing.andromeda-widget`], false);

    const source = staged.folder, installed = `${installRoot}/${manifest.id}`;
    const unsafeLink = Gio.File.new_for_path(`${source}/unsafe-link`);
    unsafeLink.make_symbolic_link('/tmp', null);
    await rejectsWorker('install', [source, installRoot, manifest.id, '--link'], 'Links and special files');
    unsafeLink.delete(null);
    for (const link of [true, true, false, true]) {
        await packageProcess('install', [source, installRoot, manifest.id, ...(link ? ['--link'] : [])]);
        const data = await packageProcess('inspect', [installed]);
        assert(Boolean(data.linkedTo) === link && (!link || data.linkedTo === source), 'Copy/link atomic replacement and About metadata');
    }
    GLib.file_set_contents(`${source}/layout.json`, JSON.stringify(doc(text('Live edit'))));
    assert(parseLayout((await packageProcess('inspect', [installed])).layout).layouts['2x1'].text === 'Live edit', 'Source edits are visible through installed link');
    await packageProcess('remove', [installRoot, manifest.id, `${temporary}/cache`]);
    assert(Gio.File.new_for_path(`${source}/manifest.json`).query_exists(null) && !Gio.File.new_for_path(installed).query_exists(null), 'Remove preserves source folder');
    await packageProcess('install', [source, installRoot, manifest.id, '--link']);
    await packageProcess('cleanup', [staged.temporary, `${temporary}/cache`]);
    await packageProcess('remove', [installRoot, manifest.id, `${temporary}/cache`]);
    assert(Gio.File.new_for_path(installed).query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.UNKNOWN,
        'Remove also unlinks a dangling developer link');
} finally {
    const child = Gio.Subprocess.new(['python3', '-I', '-c', 'import shutil,sys; shutil.rmtree(sys.argv[1])', temporary], Gio.SubprocessFlags.NONE);
    child.wait(null);
}
for (const path of ['tools/andromeda-widget', 'tools/probe/widgetSdk.js', 'docs/widgets/samples/provider/minimal.js']) {
    new Function(read(path).replace(/^#![^\n]*\n/, '').replace(/^import[^;]+;\n/gmu, '')
        .replaceAll('export ', '').replaceAll('import.meta.url', JSON.stringify(repo.resolve_relative_path(path).get_uri())));
    assert(true, `${path} parses without loading Shell or starting a provider`);
}
print(`widget-sdk: ${checks} checks passed`);
