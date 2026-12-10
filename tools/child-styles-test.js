import Gio from 'gi://Gio';

class Actor {
    constructor({visible = true, children = []} = {}) {
        this.visible = visible;
        this.children = children;
    }

    get_children() { return this.children; }
}

class Widget extends Actor {
    pseudoClasses = new Set();

    add_style_pseudo_class(name) { this.pseudoClasses.add(name); }
    has_style_pseudo_class(name) { return this.pseudoClasses.has(name); }
    remove_style_pseudo_class(name) {
        if (!this.pseudoClasses.delete(name))
            throw new Error(`Removed an absent pseudo-class ${name}`);
    }
}

const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/childStyles.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
const settleChildStyles = new Function('St',
    `${source.replace(/^import[^;]+;\n/gmu, '').replace('export function', 'function')}\nreturn settleChildStyles;`)({Widget});

function expectClasses(widget, ...expected) {
    const actual = [...widget.pseudoClasses].sort();
    if (actual.join(' ') !== expected.sort().join(' '))
        throw new Error(`Expected [${expected}], got [${actual}]`);
}

const nested = new Widget();
const hiddenFirst = new Widget({visible: false, children: [nested]});
hiddenFirst.add_style_pseudo_class('first-child');
const first = new Widget();
const middle = new Widget();
middle.add_style_pseudo_class('first-child');
middle.add_style_pseudo_class('last-child');
middle.add_style_pseudo_class('custom');
const last = new Widget();
const hiddenLast = new Widget({visible: false});
const parent = new Widget({children: [hiddenFirst, first, middle, last, hiddenLast]});

settleChildStyles(parent);
expectClasses(hiddenFirst);
expectClasses(first, 'first-child');
expectClasses(middle, 'custom');
expectClasses(last, 'last-child');
expectClasses(hiddenLast);
expectClasses(nested, 'first-child', 'last-child');

first.visible = last.visible = false;
settleChildStyles(parent);
expectClasses(first);
expectClasses(middle, 'custom', 'first-child', 'last-child');
expectClasses(last);

middle.visible = false;
settleChildStyles(parent);
expectClasses(middle, 'custom');

const deep = new Widget();
const underPlainActor = new Widget({children: [deep]});
const betweenPlainActors = new Widget();
settleChildStyles(new Widget({children: [new Actor({children: [underPlainActor]}), betweenPlainActors, new Actor()]}));
expectClasses(betweenPlainActors);
expectClasses(underPlainActor);
expectClasses(deep, 'first-child', 'last-child');

print('child styles: PASS');
