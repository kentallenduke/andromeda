// Exercise the fragment snippet cache without a display or a particular Mutter installation.
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const helper = read('lib/shaderEffect.js').replace(/^import .*;$/gm, '').replace('export ', '');
const declarations = 'uniform sampler2D tex; uniform float radius; uniform vec2 size; uniform vec4 tint;';
const body = 'cogl_color_out = cogl_color_in * texture2D(tex, cogl_tex_coord_in[0].xy) * tint * radius / size.x;';

function fixture() {
    const snippets = [];
    class ShaderEffect {
        constructor(...args) { this._init(...args); }
        _init() { this.uniforms = new Map(); }
    }
    const GObject = {registerClass(klass) {
        assert(Object.hasOwn(klass.prototype, 'vfunc_get_static_snippet'));
        return klass;
    }};
    const Cogl = {SnippetHook: {FRAGMENT: 7}, Snippet: {new(hook, globals, post) {
        assert.equal(hook, 7);
        assert.equal(globals, declarations);
        assert.equal(post, null);
        const snippet = {set_replace(code) { this.body = code; }};
        snippets.push(snippet);
        return snippet;
    }}};
    const register = new Function('Cogl', 'GObject', helper + '\nreturn registerShader;')(Cogl, GObject);
    const First = register(class First extends ShaderEffect {
        _init(radius) {
            super._init();
            this.radius = radius;
        }
    }, declarations, body);
    const Second = register(class Second extends ShaderEffect {}, declarations, body);
    return {First, Second, snippets};
}

{
    const {First, Second, snippets} = fixture();
    const effect = new First(12);
    assert.equal(effect.radius, 12);
    assert.equal(snippets.length, 0);
    const snippet = effect.vfunc_get_static_snippet();
    assert.equal(snippet.body, body);
    assert.equal(new First(8).vfunc_get_static_snippet(), snippet);
    assert.notEqual(new Second().vfunc_get_static_snippet(), snippet);
    assert.equal(snippets.length, 2);
    assert(!Object.hasOwn(First.prototype, 'set_uniform_float'));
}
console.log('Shader effects: PASS (snippet contents and per-class identity)');
