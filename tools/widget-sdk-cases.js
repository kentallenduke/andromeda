// Shared rejection corpus: both model and schema suites consume these cases.
export const manifestBase = {format: 1, id: 'com.example.Test', name: 'Test', description: 'A sample', author: 'Example', version: '1.0',
    group: 'Example tools', spans: [2, 1], minSpans: [1, 1], maxSpans: [4, 4], layout: 'layout.json'};
const text = value => ({type: 'text', text: value, style: 'title', color: 'onSurface'});
export const invalidManifests = [{format: 2}, {format: '1'}, {id: 'short'}, {id: 'a..b'}, {id: '1a.b.c'},
    {id: 'a.b.c/'}, {id: `a.${'b'.repeat(125)}.c`}, {name: ''}, {name: 'n'.repeat(41)}, {name: 7},
    {description: 'd'.repeat(121)}, {author: 'a'.repeat(41)}, {version: 'v'.repeat(41)}, {group: 'g'.repeat(41)},
    {app: '../../app.desktop'}, {app: 'app'}, {icon: '/tmp/icon.svg'}, {icon: '../icon.svg'}, {layout: '../layout.json'},
    {layout: '/layout.json'}, {layout: 'a/../../layout.json'}, {preview: '../preview.json'}, {spans: [0, 1]}, {spans: [9, 1]},
    {spans: [1.1, 1]}, {spans: [1]}, {spans: '2x1'}, {minSpans: [3, 1]}, {maxSpans: [1, 1]}, {keepAspect: 1},
    {commands: []}, {spans: null}, {keepAspect: null}, {preview: null},
    {commands: {bad: {argv: ['x'], timeout: null}}}, {commands: {bad: {argv: []}}}, {commands: {bad: {argv: ['../bad']}}},
    {commands: {bad: {argv: ['x', 1]}}}, {commands: {bad: {argv: ['x'], timeout: 0}}},
    {commands: {bad: {argv: ['x'], timeout: 31}}}, {commands: {bad: {argv: ['x'], output: 'file'}}},
    {commands: {'bad name': {argv: ['x']}}}, {refreshOn: ['timer']}, {refreshOn: 'add'}];
export const invalidNodes = [{type: 'javascript'}, {...text('x'), color: '#ff0000'}, {...text('x'), style: 'custom'},
    {...text('x'), weight: 'light'}, {...text('x'), maxLines: 11}, {...text('x'), maxLines: 1.5},
    {...text('x'), text: 'x'.repeat(501)}, {...text('x'), visible: 1}, {...text('x'), radius: 19},
    {...text('x'), align: 'left'}, {type: 'row', padding: 33, children: [text('x')]},
    {type: 'row', spacing: -1, children: [text('x')]}, {type: 'column', children: 'x'},
    {type: 'icon', name: 'x', file: 'x.png'}, {type: 'icon', name: 'x', size: 97},
    {type: 'icon', file: '../x.svg'}, {type: 'icon', name: '/tmp/x.png'},
    {type: 'button', icon: '../x.svg', action: {type: 'refresh'}},
    {type: 'image', file: '/x.png'}, {type: 'image', file: 'x.png', fit: 'stretch'},
    {...text('x'), style: null}, {type: 'icon', name: 'x', size: null},
    {type: 'progress', value: 1.1}, {type: 'progress', value: -1}, {type: 'button', label: 'x', action: {type: 'shell'}},
    {type: 'button', action: {type: 'refresh'}}];
export const invalidUris = ['javascript:alert(1)', 'data:text/plain,x', 'ftp://example.com', 'https://example.com\n'];
export const invalidCommands = ['../run', true, null, undefined];
