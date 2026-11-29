export const MAX_DOCUMENT = 256 * 1024;
export const ROLES = ['primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
    'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
    'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer', 'error', 'onError',
    'errorContainer', 'onErrorContainer', 'surface', 'surfaceDim', 'surfaceBright',
    'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh',
    'surfaceContainerHighest', 'onSurface', 'onSurfaceVariant', 'outline', 'outlineVariant'];
export const RADII = {none: 0, small: 8, medium: 16, large: 24, full: 9999};
export const TYPE_SCALE = {display: 48, headline: 32, title: 20, body: 14, label: 12};
export const NODE_TYPES = ['column', 'row', 'stack', 'spacer', 'text', 'icon', 'image', 'progress', 'button', 'divider'];
export const WIDGET_ID = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){2,}$/;
const own = (object, key) => Object.hasOwn(object, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const require = (valid, reason, path = '$') => {
    if (!valid) throw Object.assign(new Error(reason), {path});
};
const oneOf = (value, values, name, path = `$.${name}`) => require(values.includes(value), `Invalid ${name}`, path);
const number = (value, min, max, name, path = `$.${name}`) =>
    require(Number.isFinite(value) && value >= min && value <= max, `Invalid ${name}`, path);
const string = (value, max, name, empty = false, path = `$.${name}`) => require(typeof value === 'string' &&
    (empty || value.length > 0) && [...value].length <= max && !value.includes('\0'), `Invalid ${name}`, path);
const optional = (source, key, fallback) => own(source, key) ? source[key] : fallback;

export function relativePath(path) {
    return typeof path === 'string' && path.length > 0 && path.length <= 4096 &&
        !path.startsWith('/') && !path.includes('\\') && !path.includes('\0') &&
        path.split('/').every(part => part !== '..' && part !== '');
}

function document(json) {
    if (typeof json !== 'string') json = JSON.stringify(json);
    require(typeof json === 'string' && new TextEncoder().encode(json).length <= MAX_DOCUMENT, 'Document exceeds 256 KB');
    const value = JSON.parse(json);
    require(object(value) && value.format === 1, 'format must be 1', '$.format');
    return value;
}

export function parseManifest(json, folder) {
    const source = document(json), result = {format: 1};
    string(source.id, 128, 'id');
    require(WIDGET_ID.test(source.id), 'id must be reverse-DNS', '$.id');
    require(folder?.replace(/\/$/, '').split('/').at(-1) === source.id, 'Folder name must equal manifest.id', '$.id');
    for (const [key, max, required] of [['id', 128, true], ['name', 40, true],
        ['description', 120, false], ['author', 40, false], ['version', 40, false], ['group', 40, false]]) {
        if (required || own(source, key)) {
            string(source[key], max, key, !required);
            result[key] = source[key];
        }
    }
    result.group ||= 'Other widgets';
    if (own(source, 'app')) {
        string(source.app, 255, 'app');
        require(/^[A-Za-z0-9_.-]+\.desktop$/.test(source.app), 'Invalid app desktop id', '$.app');
        result.app = source.app;
    }
    for (const key of ['layout', 'preview']) {
        if (key === 'layout' || own(source, key)) {
            require(relativePath(source[key]), `${key} must stay inside the widget folder`, `$.${key}`);
            result[key] = source[key];
        }
    }
    if (own(source, 'icon')) {
        string(source.icon, 255, 'icon');
        require(/^[A-Za-z0-9_.-]+$/.test(source.icon) || relativePath(source.icon) && /\.(svg|png)$/i.test(source.icon), 'Invalid icon', '$.icon');
        require(!source.icon.startsWith('/') && !source.icon.split('/').includes('..'), 'Invalid icon', '$.icon');
        result.icon = source.icon;
    }
    for (const [key, fallback] of [['spans', [2, 2]], ['minSpans', source.spans ?? [2, 2]],
        ['maxSpans', source.spans ?? [2, 2]]]) {
        const value = optional(source, key, fallback);
        require(Array.isArray(value) && value.length === 2 && value.every(n => Number.isInteger(n) && n >= 1 && n <= 8),
            `${key} must contain two integers from 1 to 8`, `$.${key}`);
        result[key] = [...value];
    }
    require(result.spans.every((n, i) => n >= result.minSpans[i] && n <= result.maxSpans[i]), 'minSpans ≤ spans ≤ maxSpans required', '$.spans');
    if (own(source, 'keepAspect')) require(typeof source.keepAspect === 'boolean', 'Invalid keepAspect', '$.keepAspect');
    result.keepAspect = source.keepAspect ?? false;
    result.commands = {};
    if (own(source, 'commands')) {
        require(object(source.commands) && Object.keys(source.commands).length <= 64, 'Invalid commands', '$.commands');
        for (const [name, command] of Object.entries(source.commands)) {
            const path = `$.commands[${JSON.stringify(name)}]`;
            require(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name) && object(command), 'Invalid command name', path);
            require(Array.isArray(command.argv) && command.argv.length > 0 && command.argv.length <= 128, 'Invalid argv', `${path}.argv`);
            command.argv.forEach((arg, i) => string(arg, 4096, 'argv argument', true, `${path}.argv[${i}]`));
            require(command.argv[0].length > 0 && (command.argv[0].startsWith('/') || relativePath(command.argv[0])),
                'Relative program must stay inside the widget folder', `${path}.argv[0]`);
            number(optional(command, 'timeout', 10), 1, 30, 'command timeout', `${path}.timeout`);
            oneOf(optional(command, 'output', 'none'), ['layout', 'none'], 'command output', `${path}.output`);
            Object.defineProperty(result.commands, name, {enumerable: true, configurable: true,
                value: {argv: [...command.argv], timeout: command.timeout ?? 10, output: command.output ?? 'none'}});
        }
    }
    require(!own(source, 'refreshOn') || Array.isArray(source.refreshOn) &&
        source.refreshOn.every(event => ['add', 'unlock', 'resume'].includes(event)), 'Invalid refreshOn', '$.refreshOn');
    result.refreshOn = [...new Set(source.refreshOn ?? [])];
    return result;
}

export function parseAction(action, path = '$.action') {
    require(object(action), 'Invalid action', path);
    switch (action.type) {
    case 'open-app': case 'refresh': return {type: action.type};
    case 'open-uri':
        string(action.uri, 4096, 'URI', false, `${path}.uri`);
        require(/^(https?:|mailto:|file:)/i.test(action.uri) && !/[\r\n]/.test(action.uri), 'URI scheme is not allowed', `${path}.uri`);
        return {type: action.type, uri: action.uri};
    case 'command':
        require(typeof action.command === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(action.command),
            'Invalid action command', `${path}.command`);
        return {type: action.type, command: action.command};
    case 'activate':
        string(action.id, 128, 'activation id', false, `${path}.id`);
        return {type: action.type, id: action.id};
    default: throw Object.assign(new Error('Unknown action type'), {path: `${path}.type`});
    }
}

export function parseLayout(json, {imagePath = relativePath, diagnostics = null} = {}) {
    const source = document(json), warnings = new Set();
    require(object(source.layouts), 'layouts must be an object', '$.layouts');
    const result = {format: 1, layouts: {}, background: optional(source, 'background', 'surfaceContainer')};
    oneOf(result.background, ROLES.filter(role => role.startsWith('surface')), 'background surface role', '$.background');
    if (own(source, 'action')) result.action = parseAction(source.action);
    let nodes = 0;
    const warn = (message, path) => { warnings.add(message); diagnostics?.push({path, message}); };
    const visit = (node, depth, images, path) => {
        try {
            require(++nodes <= 200, 'Layout exceeds 200 nodes');
            require(depth <= 12, 'Layout exceeds depth 12');
            require(object(node), 'Invalid node');
            oneOf(node.type, NODE_TYPES, 'node type', '$.type');
            const clean = {type: node.type};
            for (const key of ['id', 'visible', 'expand', 'align', 'valign', 'radius', 'background', 'color']) {
                if (!own(node, key)) continue;
                const value = node[key];
                if (key === 'id') string(value, 128, key);
                else if (key === 'visible' || key === 'expand') require(typeof value === 'boolean', `Invalid ${key}`, `$.${key}`);
                else if (key === 'align' || key === 'valign') oneOf(value, ['start', 'center', 'end', 'fill'], key);
                else if (key === 'radius') oneOf(value, Object.keys(RADII), key);
                else oneOf(value, ROLES, key);
                clean[key] = value;
            }
            if (['column', 'row', 'stack'].includes(node.type)) {
                for (const key of ['padding', 'spacing']) {
                    number(optional(node, key, 0), 0, 32, key);
                    clean[key] = node[key] ?? 0;
                }
                require(Array.isArray(node.children), 'Container needs children', '$.children');
                clean.children = [];
                for (const [index, child] of node.children.entries()) {
                    if (nodes >= 200) { warn('Layout exceeds 200 nodes', `${path}.children[${index}]`); break; }
                    const parsed = visit(child, depth + 1, images, `${path}.children[${index}]`);
                    if (parsed) clean.children.push(parsed);
                }
                require(clean.children.length > 0, 'Empty container', '$.children');
            } else if (node.type === 'text') {
                string(node.text, 500, 'text', true);
                clean.text = node.text;
                clean.style = optional(node, 'style', 'body'); clean.weight = optional(node, 'weight', 'regular');
                oneOf(clean.style, Object.keys(TYPE_SCALE), 'text style', '$.style');
                oneOf(clean.weight, ['regular', 'medium', 'bold'], 'text weight', '$.weight');
                clean.maxLines = optional(node, 'maxLines', 10);
                require(Number.isInteger(clean.maxLines), 'Invalid maxLines', '$.maxLines');
                number(clean.maxLines, 1, 10, 'maxLines');
            } else if (node.type === 'icon') {
                require(own(node, 'name') !== own(node, 'file'), 'Icon needs name or file');
                if (own(node, 'file')) {
                    require(imagePath(node.file) && /\.(svg|png)$/i.test(node.file), 'Invalid icon file', '$.file');
                    clean.file = node.file;
                } else {
                    string(node.name, 255, 'icon name', false, '$.name');
                    require(/^[A-Za-z0-9_.-]+$/.test(node.name), 'Icon name must be a themed icon', '$.name');
                    clean.name = node.name;
                }
                number(optional(node, 'size', 24), 12, 96, 'icon size', '$.size'); clean.size = node.size ?? 24;
            } else if (node.type === 'image') {
                require(++images.count <= 4, 'Layout exceeds 4 images');
                require(imagePath(node.file), 'Image must be in widget folder or cache', '$.file');
                clean.file = node.file;
                clean.fit = optional(node, 'fit', 'contain'); oneOf(clean.fit, ['cover', 'contain'], 'image fit', '$.fit');
                for (const key of ['width', 'height']) {
                    if (own(node, key)) { number(node[key], 1, 2048, key); clean[key] = node[key]; }
                }
            } else if (node.type === 'progress') {
                number(node.value, 0, 1, 'progress value', '$.value'); clean.value = node.value;
                clean.shape = optional(node, 'shape', 'linear'); oneOf(clean.shape, ['linear', 'circular'], 'progress shape', '$.shape');
                clean.track = optional(node, 'track', 'surfaceContainerHighest'); oneOf(clean.track, ROLES, 'track role', '$.track');
            } else if (node.type === 'button') {
                require(own(node, 'label') || own(node, 'icon'), 'Button needs label or icon');
                if (own(node, 'label')) { string(node.label, 500, 'button label', false, '$.label'); clean.label = node.label; }
                if (own(node, 'icon')) {
                    string(node.icon, 255, 'button icon', false, '$.icon');
                    require(/^[A-Za-z0-9_.-]+$/.test(node.icon), 'Button icon must be a themed icon', '$.icon');
                    clean.icon = node.icon;
                }
                clean.action = parseAction(node.action);
                clean.style = optional(node, 'style', 'filled'); oneOf(clean.style, ['filled', 'tonal', 'text'], 'button style', '$.style');
            }
            return clean;
        } catch (error) { warn(error.message, path + (error.path ?? '$').slice(1)); return null; }
    };
    for (const [key, tree] of Object.entries(source.layouts)) {
        const path = `$.layouts[${JSON.stringify(key)}]`;
        if (!/^[1-8]x[1-8]$/.test(key)) { warn(`Invalid layout key: ${key}`, path); continue; }
        if (nodes >= 200) { warn('Layout exceeds 200 nodes', path); break; }
        const clean = visit(tree, 1, {count: 0}, path);
        if (clean) result.layouts[key] = clean;
    }
    result.warnings = [...warnings];
    require(Object.values(result.layouts).some(renderable), 'No renderable layout');
    return result;
}

function renderable(node) {
    return node.visible !== false && (node.children ? node.children.some(renderable) : !['spacer', 'divider'].includes(node.type));
}

export function pickLayout(layouts, w, h) {
    const keys = Object.keys(layouts).map(key => ({key, spans: key.split('x').map(Number)}))
        .sort((a, b) => a.spans[0] * a.spans[1] - b.spans[0] * b.spans[1] || a.spans[0] - b.spans[0]);
    const fits = keys.filter(({spans}) => spans[0] <= w && spans[1] <= h);
    const chosen = fits.at(-1) ?? keys[0];
    return chosen ? {...chosen, tree: layouts[chosen.key], scale: Math.min(1, w / chosen.spans[0], h / chosen.spans[1])} : null;
}

export function treeShape(node) {
    return JSON.stringify([node.type, node.shape, node.file, node.name, node.icon,
        node.children?.map(child => treeShape(child))]);
}

export function installLabel(installed) {
    return installed ? `Replace version ${installed.version || 'unknown'}` : 'Install';
}

export function mergeWidgets(builtins, external) {
    return [...builtins, ...external.filter(entry => !builtins.some(widget => widget.kind === entry.kind))];
}

export function missingWidget(kind, name) {
    return {kind, title: name || kind.replace(/^x:/, ''), missing: true, spans: [2, 1],
        minSpans: [1, 1], maxSpans: [8, 8], keepAspect: false};
}

// The platform adapter owns processes and sources; one pending request is retained.
export class CommandQueue {
    constructor(run, report = () => {}) {
        this._run = run; this._report = report; this._alive = true;
    }

    request(name) {
        if (!this._alive) return;
        if (this._running) { this._pending = name; return; }
        const job = this._running = {};
        Promise.resolve().then(() => {
            if (!this._alive || this._running !== job) return;
            const {promise, cancel} = this._run(name);
            job.cancel = cancel;
            return promise;
        }).catch(error => { if (this._alive && this._running === job) this._report(error); }).finally(() => {
            if (this._running !== job) return;
            this._running = null;
            const pending = this._pending; this._pending = null;
            if (this._alive && pending) this.request(pending);
        });
    }

    destroy() {
        this._alive = false; this._pending = null;
        this._running?.cancel?.(); this._running = null;
    }

    cancel() {
        this._pending = null;
        const running = this._running;
        this._running = null;
        running?.cancel?.();
    }
}
