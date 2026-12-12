import Gio from 'gi://Gio';
import {notificationEdge} from '../lib/notificationEdge.js';

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

const monitor = {x: -100, width: 1200};
check(notificationEdge(monitor, false, 400, 1) === 1076, 'LTR uses the right edge at scale 1');
check(notificationEdge(monitor, true, 800, 2) === -52, 'RTL uses the left edge at scale 2');
const narrow = {x: 300, width: 412};
check(notificationEdge(narrow, false, 400, 1) === 700, 'LTR shrinks the inset in a narrow area');
check(notificationEdge(narrow, true, 400, 1) === 312, 'RTL shrinks the inset in a narrow area');
check(notificationEdge(narrow, false, 440, 1) === 712, 'A banner wider than the area has no inset');
check(notificationEdge({x: 12.6, width: 640}, true, 400, 1) === 37, 'Edge placement rounds to whole pixels');

class Signals {
    constructor() {
        this.handlers = [];
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.push({name: args[i], callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        this.handlers = this.handlers.filter(handler => handler.owner !== owner);
    }

    emit(signal) {
        for (const {name, callback} of this.handlers) {
            if (name === signal)
                callback(this);
        }
    }
}

const ActorAlign = {START: 1, CENTER: 2, END: 3};
const TextDirection = {LTR: 0, RTL: 1};
const theme = Object.assign(new Signals(), {scale_factor: 1});
const display = new Signals();
const panelBox = Object.assign(new Signals(), {visible: true});
const workArea = {x: -60, width: 1160};
const layout = Object.assign(new Signals(), {panelBox, primaryIndex: 0, primaryMonitor: monitor,
    getWorkAreaForMonitor: () => workArea});
const bin = Object.assign(new Signals(), {translation_x: 0, translation_y: -12, text_direction: TextDirection.LTR,
    child: null, get_first_child() { return this.child; }});
const tray = {_bannerBin: bin, bannerAlignment: ActorAlign.CENTER};
const session = Object.assign(new Signals(), {panel: {left: [], center: ['dateMenu'], right: []}});
const panelOwner = {};
session.connectObject('updated', () => { tray.bannerAlignment = ActorAlign.CENTER; }, panelOwner);

const directory = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(directory.resolve_relative_path('features/bannerEdge.js').load_contents(null)[1]);
const BannerEdgeFeature = new Function('Main', 'St', 'Clutter', 'global', 'notificationEdge',
    source.slice(source.indexOf('export class BannerEdgeFeature')).replace('export class', 'return class'))(
    {messageTray: tray, sessionMode: session, layoutManager: layout}, {ThemeContext: {get_for_stage: () => theme}},
    {ActorAlign, TextDirection}, {display}, notificationEdge);
const feature = new BannerEdgeFeature();

feature.enable();
check(tray.bannerAlignment === ActorAlign.END && bin.translation_x === 0, 'Enable aligns the empty bin to END');
bin.child = {
    ensure_style() {},
    get margin_left() { return 4 * theme.scale_factor; },
    get margin_right() { return 4 * theme.scale_factor; },
    get_preferred_width: () => [0, 408 * theme.scale_factor],
};
tray.bannerAlignment = ActorAlign.CENTER;
bin.emit('child-added');
check(tray.bannerAlignment === ActorAlign.END && bin.translation_x === -20,
    'A new banner reasserts END and compensates for stock CSS margins');
session.emit('updated');
check(tray.bannerAlignment === ActorAlign.END, 'Session update reasserts END after Panel resets it');
workArea.width -= 64;
display.emit('workareas-changed');
const workRight = workArea.x + workArea.width;
const bannerRight = workRight - bin.child.margin_right + bin.translation_x;
check(bannerRight === workRight - 24 * theme.scale_factor, 'A right strut keeps the banner inset from the work-area edge');
panelBox.visible = false;
panelBox.emit('notify::visible');
check(bin.translation_x === -20, 'Without the panel, stock alignment uses the monitor');
bin.text_direction = TextDirection.RTL;
bin.emit('notify::text-direction');
check(bin.translation_x === 20, 'RTL offsets the banner to the right of the left edge');
theme.scale_factor = 2;
theme.emit('changed');
check(bin.translation_x === 40, 'The inset follows the St theme scale');
layout.primaryMonitor = {x: 0, width: 812};
layout.emit('monitors-changed');
check(bin.translation_x === 4, 'An active banner recomputes its inset on a narrow monitor');

feature.disable();
check(tray.bannerAlignment === ActorAlign.CENTER && bin.translation_x === 0 && bin.translation_y === -12,
    'Disable restores the stock alignment and clears only the horizontal offset');
check([theme, display, panelBox, layout, bin, session].every(actor =>
    actor.handlers.every(handler => handler.owner !== feature)), 'Disable disconnects all feature handlers');
tray.bannerAlignment = ActorAlign.START;
bin.translation_x = 8;
bin.emit('child-added');
check(tray.bannerAlignment === ActorAlign.START && bin.translation_x === 8, 'A banner after the handoff keeps its new placement');

for (const [side, alignment] of [['left', ActorAlign.START], ['right', ActorAlign.END]]) {
    feature.enable();
    session.panel = {left: [], center: [], right: [], [side]: ['dateMenu']};
    feature.disable();
    check(tray.bannerAlignment === alignment && bin.translation_x === 0, `Disable restores the current mode's ${side} alignment`);
}
print('Notification edge and lock/login banner placement PASS');
