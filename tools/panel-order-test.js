// No display, Shell or session bus: gjs -m tools/panel-order-test.js
import Gio from 'gi://Gio';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const strip = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const loadPlace = new Function('Main', `${strip(read('lib/panelOrder.js'))}\nreturn placeInStatusArea;`);

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

class Actor {
    constructor(name) {
        this.name = name;
        this.parent = null;
        this.children = [];
        this.moves = 0;
    }

    get_parent() { return this.parent; }
    get_children() { return [...this.children]; }

    insert_child_at_index(child, index) {
        child.parent?.remove_child(child);
        child.parent = this;
        this.children.splice(index, 0, child);
    }

    remove_child(child) {
        assert(child.parent === this, 'removed actor belongs to this box');
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
    }

    set_child_below_sibling(child, sibling) {
        assert(sibling.parent === this, 'anchor belongs to this box');
        this.remove_child(child);
        this.insert_child_at_index(child, this.children.indexOf(sibling));
        child.moves++;
    }

    set_child_above_sibling(child, sibling) {
        this.remove_child(child);
        const index = sibling ? this.children.indexOf(sibling) + 1 : this.children.length;
        this.insert_child_at_index(child, index);
        child.moves++;
    }

    destroy() { this.parent?.remove_child(this); }
}

const STOCK_USER = ['screenRecording', 'screenSharing', 'dwellClick', 'a11y', 'keyboard', 'quickSettings'];
const STOCK_LOCK = ['dwellClick', 'a11y', 'keyboard', 'quickSettings'];
const FEATURES = ['notifications', 'magic-pointer', 'clipboard', 'axb35-power', 'system-tray', 'tote', 'agents', 'focus', 'media'];
const USER_ONLY = FEATURES.filter(role => role !== 'focus' && role !== 'axb35-power');
const ORDER = 'screenRecording screenSharing media focus agents tote dwellClick a11y keyboard system-tray axb35-power clipboard magic-pointer notifications quickSettings';
const SEEDS = [1, 2, 7, 19, 31, 42, 97, 123, 257, 997, 4096, 65535];

function expectOrder(box, expected, message) {
    const actual = box.get_children().map(child => child.name).join(' ');
    assert(actual === expected, `${message}: expected ${expected}, got ${actual}`);
}

function setup() {
    const box = new Actor('right box');
    const statusArea = Object.fromEntries(STOCK_USER.map(role => [role, {container: new Actor(role)}]));
    const place = loadPlace({panel: {_rightBox: box, statusArea}});

    // Panel._updateBox appends the stock indicators to the children already in the box.
    function reappendStock(roles) {
        const start = box.children.length;
        roles.forEach((role, index) => box.insert_child_at_index(statusArea[role].container, start + index));
    }

    function add(role, position = 0) {
        const container = new Actor(role);
        box.insert_child_at_index(container, position);
        const button = {container};
        if (FEATURES.includes(role))
            place(button, role);
        return button;
    }

    reappendStock(STOCK_USER);
    return {box, statusArea, place, add, reappendStock};
}

function shuffle(roles, seed) {
    const order = [...roles];
    for (let i = order.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const j = Math.floor(seed / 2 ** 32 * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

for (const seed of SEEDS) {
    const {box, add, place} = setup();
    const roles = shuffle([...FEATURES, 'recording-chip'], seed);
    const buttons = Object.fromEntries(roles.map(role => [role, add(role)]));
    expectOrder(box, `recording-chip ${ORDER}`, `login with seed ${seed}`);

    const moves = box.children.map(child => child.moves).join();
    for (const role of FEATURES)
        place(buttons[role], role);
    expectOrder(box, `recording-chip ${ORDER}`, `re-placing with seed ${seed}`);
    assert(box.children.map(child => child.moves).join() === moves, 'already ordered actors keep their slots');
}

for (const seed of SEEDS) {
    const {box, add, place, reappendStock} = setup();
    const buttons = Object.fromEntries(FEATURES.map(role => [role, add(role)]));
    for (const role of USER_ONLY)
        buttons[role].container.destroy();
    reappendStock(STOCK_LOCK);
    place(buttons.focus, 'focus');
    expectOrder(box, 'screenRecording screenSharing focus dwellClick a11y keyboard axb35-power quickSettings', 'lock');

    reappendStock(STOCK_USER);
    expectOrder(box, `focus axb35-power ${STOCK_USER.join(' ')}`, 'stock re-append on unlock');
    for (const role of shuffle(USER_ONLY, seed))
        buttons[role] = add(role);
    expectOrder(box, ORDER, `unlock with seed ${seed}`);

    for (const {container} of Object.values(buttons))
        container.destroy();
    expectOrder(box, STOCK_USER.join(' '), 'stock order after button destruction');
    assert(box.children.every(child => !Object.hasOwn(child, '_chromeosPanelRole')), 'stock actors keep their own roles');
}

{
    const {box, statusArea, add, place} = setup();
    const buttons = Object.fromEntries(FEATURES.map(role => [role, add(role)]));
    const chip = add('transient-chip', box.children.indexOf(statusArea.quickSettings.container));
    const dots = add('overflow-dots', box.children.length);
    const unranked = add('other-extension');
    for (const role of ['focus', 'agents', 'tote', 'notifications'])
        place(buttons[role], role);
    expectOrder(box, `other-extension ${ORDER.replace('quickSettings', 'transient-chip quickSettings overflow-dots')}`,
        'transient chip, overflow dots and other extension keep their places');
    assert([chip, dots, unranked].every(({container}) => container.moves === 0), 'unranked actors are never moved');
}

print('Panel order: randomized login and unlock, lock replay, idempotence, unranked actors and stock restoration PASS');
